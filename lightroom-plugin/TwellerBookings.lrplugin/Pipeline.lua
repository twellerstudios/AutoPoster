--[[
    After the shoot: Lightroom's part, done in the background while Lightroom is open
    (runs inside the Studio Sync loop). Tweller Studio writes what it wants in the studio
    index (row.pipeline); this answers in <shoot>\.studio\lightroom.json:

      mark    RAWs are in: import them in place and mark the client's picks
      render  Imagen's edits are back: render the picks as JPEGs into EDIT\AI source
      final   finished photos are in EDIT\Final: import them into "Final edits"
      send    you approved in Tweller Studio: export "Final edits" to the client gallery

    Each step runs once per request and records what happened, so nothing repeats.
]]
local LrApplication   = import 'LrApplication'
local LrExportSession = import 'LrExportSession'
local LrFileUtils     = import 'LrFileUtils'
local LrPathUtils     = import 'LrPathUtils'
local LrTasks         = import 'LrTasks'

local Common = require 'Common'
local Json   = require 'Json'
local Picks  = require 'Picks'

local Pipeline = {}

local function readStatus( row )
    return Common.readJson( row.pipeline.status_file ) or {}
end

local function writeStatus( row, st )
    st.updated = os.date( '!%Y-%m-%dT%H:%M:%SZ' )
    local path = row.pipeline.status_file
    local f = io.open( path .. '.tmp', 'wb' )
    if not f then return end
    f:write( Json.encode( st ) )
    f:close()
    if LrFileUtils.exists( path ) then LrFileUtils.delete( path ) end
    LrFileUtils.move( path .. '.tmp', path )
end

local function pickPhotos( catalog, row )
    local cols
    LrTasks.pcall( function()
        catalog:withWriteAccessDo( 'Tweller Studio collections', function() cols = Common.ensureCollections( catalog, row ) end, { timeout = 10 } )
    end )
    return cols, cols and cols.picks:getPhotos() or {}
end

-- ── mark: import + client picks
local function mark( row, st )
    Common.importSession( row, true )
    local data
    if row.code and not row.code:match( '^LOCAL%-' ) and Common.trim( Common.prefs().apiKey ) ~= '' then
        data = Common.selections( row.code )
    end
    if not data or not data.submitted then
        data = row.choice and { submitted = true, picks = row.choice.picks } or nil
    end
    if not data then return end
    local r = Picks.apply( row, data, false, row.client or Common.sessionTitle( row ) )
    if r.ok then
        st.marked, st.missing, st.picks = r.matched, r.missing, #r.frames
        Common.log( 'pipeline: marked ' .. r.matched .. ' picks for ' .. Common.sessionTitle( row ) )
    else
        st.error = 'marking picks: ' .. tostring( r.err )
    end
end

-- ── render: picks → JPEGs named by frame, for the backdrop step
local function render( row, st )
    local catalog = LrApplication.activeCatalog()
    local _, photos = pickPhotos( catalog, row )
    if #photos == 0 then st.error = 'no photos in Client picks to render'; return end
    LrFileUtils.createAllDirectories( row.pipeline.source_dir )
    local session = LrExportSession {
        photosToExport = photos,
        exportSettings = {
            LR_export_destinationType      = 'specificFolder',
            LR_export_destinationPathPrefix = row.pipeline.source_dir,
            LR_export_useSubfolder         = false,
            LR_collisionHandling           = 'overwrite',
            LR_renamingTokensOn            = false,       -- keeps DSC04674 → DSC04674.jpg
            LR_format                      = 'JPEG',
            LR_jpeg_quality                = 0.95,
            LR_export_colorSpace           = 'sRGB',
            LR_size_doConstrain            = false,
            LR_outputSharpeningOn          = false,
            LR_minimizeEmbeddedMetadata    = false,
            LR_reimportExportedPhoto       = false,
        },
    }
    local n = 0
    for _, rendition in session:renditions() do
        local ok = rendition:waitForRender()
        if ok then n = n + 1 end
    end
    st.rendered = n
    Common.log( 'pipeline: rendered ' .. n .. ' for ' .. Common.sessionTitle( row ) )
end

-- ── final: EDIT\Final → "Final edits"
local function final( row, st )
    local dir = row.pipeline.final_dir
    if not LrFileUtils.exists( dir ) then return end
    local catalog = LrApplication.activeCatalog()
    local files = {}
    for path in LrFileUtils.files( dir ) do
        local ext = ( LrPathUtils.extension( path ) or '' ):lower()
        if ext == 'png' or ext == 'jpg' or ext == 'tif' then files[ #files + 1 ] = path end
    end
    local count = 0
    local ok, err = LrTasks.pcall( function()
        catalog:withWriteAccessDo( 'Tweller Studio: final edits', function()
            local cols = Common.ensureCollections( catalog, row )
            local add = {}
            for _, path in ipairs( files ) do
                local photo = catalog:findPhotoByPath( path )
                if not photo then
                    local okA, p = LrTasks.pcall( function() return catalog:addPhoto( path ) end )
                    photo = okA and p or nil
                end
                if photo then
                    photo:setPropertyForPlugin( _PLUGIN, 'sessionCode', row.code or '' )
                    photo:setPropertyForPlugin( _PLUGIN, 'frame', ( Common.stem( path ):gsub( '%-christmas$', '' ) ) )
                    add[ #add + 1 ] = photo
                end
            end
            if #add > 0 then cols.final:addPhotos( add ) end
            count = #cols.final:getPhotos()
        end, { timeout = 60 } )
    end )
    if ok then st.final_count = count else st.error = 'final edits: ' .. tostring( err ) end
end

-- ── send: "Final edits" → the client's gallery, through this plug-in's own export
local function send( row, st )
    local catalog = LrApplication.activeCatalog()
    local cols
    LrTasks.pcall( function()
        catalog:withWriteAccessDo( 'Tweller Studio collections', function() cols = Common.ensureCollections( catalog, row ) end, { timeout = 10 } )
    end )
    local photos = cols and cols.final:getPhotos() or {}
    if #photos == 0 then st.error = 'nothing in Final edits to send'; return end
    local p = Common.prefs()
    local tmp = LrPathUtils.child( row.pipeline.edit_dir, 'Delivered' )
    LrFileUtils.createAllDirectories( tmp )
    local session = LrExportSession {
        photosToExport = photos,
        exportSettings = {
            LR_exportServiceProvider       = _PLUGIN.id,
            LR_exportServiceProviderTitle  = 'Tweller Bookings - Auto Upload',
            LR_format                      = 'JPEG',
            LR_jpeg_quality                = 1,
            LR_export_colorSpace           = 'sRGB',
            LR_size_doConstrain            = false,
            LR_renamingTokensOn            = false,
            LR_export_destinationType      = 'specificFolder',
            LR_export_destinationPathPrefix = tmp,
            LR_export_useSubfolder         = false,
            LR_collisionHandling           = 'overwrite',
            siteUrl         = p.siteUrl,
            apiKey          = p.apiKey,
            sessionCode     = row.code,
            localExportDir  = tmp,
            uploadToSite    = true,
            uploadTarget    = 'gallery',
            advanceStage    = true,
            galleryPassword = row.pipeline.gallery_password or '',
        },
    }
    local ok, err = LrTasks.pcall( function() session:doExportOnCurrentTask() end )
    if ok then
        st.sent_at = os.date( '!%Y-%m-%dT%H:%M:%SZ' )
        st.sent_count = #photos
        Common.log( 'pipeline: sent ' .. #photos .. ' to the gallery for ' .. Common.sessionTitle( row ) )
    else
        st.error = 'sending: ' .. tostring( err )
    end
end

function Pipeline.step()
    for _, row in ipairs( Common.loadIndex() ) do
        local pl = row.pipeline
        if pl and pl.status_file then
            local st = readStatus( row )
            local before = Json.encode( st )
            st.error = nil
            local picks = #( row.picks or {} )
            if pl.mark and ( ( st.marked or 0 ) < picks or st.picks ~= picks ) then mark( row, st ) end
            if pl.render and ( st.rendered or 0 ) < picks then render( row, st ) end
            if pl.final and ( st.final_count or 0 ) < picks then final( row, st ) end
            if pl.send and not st.sent_at then send( row, st ) end
            if Json.encode( st ) ~= before then writeStatus( row, st ) end
        end
    end
end

return Pipeline
