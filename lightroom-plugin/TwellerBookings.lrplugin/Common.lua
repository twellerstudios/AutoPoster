--[[
    Shared helpers for the Tweller Bookings / Tweller Studio plug-in:
    settings, website calls, the studio index, frame matching and the
    catalog work (import in place, collections, flags).

    A frame id is the camera's file stem (DSC02263). JPG, RAW, proof and
    client pick all share it, so matching is by stem, case-insensitive.
]]

local LrApplication = import 'LrApplication'
local LrDialogs     = import 'LrDialogs'
local LrFileUtils   = import 'LrFileUtils'
local LrHttp        = import 'LrHttp'
local LrLogger      = import 'LrLogger'
local LrPathUtils   = import 'LrPathUtils'
local LrPrefs       = import 'LrPrefs'
local LrTasks       = import 'LrTasks'

local Json = require 'Json'

local logger = LrLogger( 'TwellerBookings' )
logger:enable( 'logfile' )

local Common = {}

Common.ROOT_SET   = 'Tweller Studio'
Common.PICKS_NAME = 'Client picks'
Common.ALL_NAME   = 'All RAWs'
Common.FINAL_NAME = 'Final edits'
Common.RAW_EXT    = { arw = true, dng = true, cr2 = true, cr3 = true, nef = true, raf = true, orf = true, rw2 = true }

function Common.log( msg )
    logger:trace( tostring( msg ) )
end

function Common.trim( s )
    return s and tostring( s ):match( '^%s*(.-)%s*$' ) or ''
end

function Common.urlencode( s )
    if not s then return '' end
    return ( tostring( s ):gsub( '([^%w%-%.%_%~])', function( c ) return string.format( '%%%02X', string.byte( c ) ) end ) )
end

-- ─────────────────────────────────────────── settings

function Common.prefs()
    local p = LrPrefs.prefsForPlugin()
    if p.siteUrl == nil then p.siteUrl = 'https://twellerstudios.com' end
    if p.apiKey == nil then p.apiKey = '' end
    if p.photosRoot == nil or p.photosRoot == '' then
        p.photosRoot = LrPathUtils.child( LrPathUtils.getStandardFilePath( 'pictures' ), 'Tweller Studio' )
    end
    if p.autoImport == nil then p.autoImport = true end
    if p.importJpgWithoutRaw == nil then p.importJpgWithoutRaw = true end
    if p.developPreset == nil then p.developPreset = '' end
    if p.keywordBackdrops == nil then p.keywordBackdrops = true end
    return p
end

-- ─────────────────────────────────────────── frames

--- DSC02263.ARW → DSC02263
function Common.stem( name )
    local leaf = LrPathUtils.leafName( tostring( name or '' ) )
    return ( leaf:gsub( '%.[^%.]*$', '' ) ):upper()
end

--- True when a file belongs to a frame: same stem, or the stem plus a suffix
--- after a separator (DSC02281-christmas, DSC02281 copy, DSC02281_edit).
function Common.matchesFrame( fileStem, frame )
    fileStem, frame = tostring( fileStem ):upper(), tostring( frame ):upper()
    if fileStem == frame then return true end
    if fileStem:sub( 1, #frame ) ~= frame then return false end
    local nextChar = fileStem:sub( #frame + 1, #frame + 1 )
    return nextChar ~= '' and not nextChar:match( '%w' )
end

function Common.isRawPath( path )
    local ext = ( LrPathUtils.extension( path ) or '' ):lower()
    return Common.RAW_EXT[ ext ] == true
end

-- ─────────────────────────────────────────── website

local function apiBase( siteUrl )
    return Common.trim( siteUrl ):gsub( '/+$', '' ) .. '/wp-json/tweller-flow-2/v1'
end

local function headers( apiKey, extra )
    local h = {
        { field = 'X-Tweller-Key', value = apiKey },
        { field = 'Authorization', value = 'Bearer ' .. apiKey },
        { field = 'Accept', value = 'application/json' },
    }
    for _, x in ipairs( extra or {} ) do h[ #h + 1 ] = x end
    return h
end

--- Turn an LrHttp reply into data or a message a person can act on.
local function interpret( body, hdrs )
    local status = hdrs and hdrs.status or 0
    if not body or body == '' then
        local err = hdrs and hdrs.error and ( hdrs.error.errorCode or hdrs.error.name ) or 'no response'
        return nil, 'Could not reach the website (' .. tostring( err ) .. '). Check the internet connection and the address.'
    end
    local data = Json.decode( body )
    if status == 401 or status == 403 then
        return nil, 'The website refused the API key. Copy it again from Tweller Bookings → Settings → Automation.'
    end
    if status == 404 and ( not data or data.code == 'rest_no_route' ) then
        return nil, 'The website does not have this feature yet. Update the Tweller Bookings plug-in on the website to 3.77 or later.'
    end
    if type( data ) ~= 'table' then
        return nil, 'The website sent back something unexpected (HTTP ' .. tostring( status ) .. ').'
    end
    if status >= 400 or data.ok == false then
        return nil, tostring( data.message or ( 'Website error (HTTP ' .. tostring( status ) .. ')' ) )
    end
    return data
end

function Common.get( path, params )
    local p = Common.prefs()
    local url = apiBase( p.siteUrl ) .. path
    local q = {}
    for k, v in pairs( params or {} ) do q[ #q + 1 ] = Common.urlencode( k ) .. '=' .. Common.urlencode( v ) end
    if #q > 0 then url = url .. '?' .. table.concat( q, '&' ) end
    local body, hdrs = LrHttp.get( url, headers( Common.trim( p.apiKey ) ), 30 )
    return interpret( body, hdrs )
end

function Common.post( path, fields )
    local p = Common.prefs()
    local parts = { 'api_key=' .. Common.urlencode( Common.trim( p.apiKey ) ) }
    for k, v in pairs( fields or {} ) do parts[ #parts + 1 ] = Common.urlencode( k ) .. '=' .. Common.urlencode( v ) end
    local body, hdrs = LrHttp.post( apiBase( p.siteUrl ) .. path, table.concat( parts, '&' ),
        headers( Common.trim( p.apiKey ), { { field = 'Content-Type', value = 'application/x-www-form-urlencoded' } } ), 'POST', 30 )
    return interpret( body, hdrs )
end

function Common.selections( code )
    return Common.get( '/studio/session/' .. Common.urlencode( code ) .. '/selections' )
end

--- Every name the photos in a client's gallery go by. Files are named after the shoot
--- (<shoot code>-001.jpg), so the website also says what each was called in the camera.
--- Returns stems, or nil and why; then how many photos are online.
function Common.galleryStems( code )
    local data, err = Common.get( '/gallery/' .. Common.urlencode( code ) .. '/filenames' )
    if not data then return nil, err end
    local stems = {}
    for _, name in ipairs( data.filenames or {} ) do stems[ #stems + 1 ] = Common.stem( name ) end
    return stems, data.count or #stems
end

-- ─────────────────────────────────────────── the studio index

function Common.readJson( path )
    if not path or not LrFileUtils.exists( path ) then return nil end
    local f = io.open( path, 'rb' )
    if not f then return nil end
    local text = f:read( '*a' )
    f:close()
    return Json.decode( text )
end

function Common.bridgeDir()
    return LrPathUtils.child( Common.prefs().photosRoot, '.tweller-studio' )
end

--- Sessions the desktop app has shot, newest first.
function Common.loadIndex()
    local idx = Common.readJson( LrPathUtils.child( Common.bridgeDir(), 'sessions.json' ) )
    return ( idx and idx.sessions ) or {}
end

function Common.activeSession()
    local act = Common.readJson( LrPathUtils.child( Common.bridgeDir(), 'active.json' ) )
    if not act or not act.folder or act.folder == '' then return nil end
    for _, s in ipairs( Common.loadIndex() ) do
        if s.folder == act.folder then return s end
    end
    return nil
end

function Common.findSession( code )
    for _, s in ipairs( Common.loadIndex() ) do
        if s.code == code then return s end
    end
    return nil
end

function Common.sessionTitle( s )
    return ( s.date or '' ) .. ' ' .. ( s.client or 'Client' )
end

-- ─────────────────────────────────────────── catalog work (call inside withWriteAccessDo)

--- Tweller Studio › 2026-12-06 Client › { All RAWs, Client picks, Final edits }
function Common.ensureCollections( catalog, s )
    local root = catalog:createCollectionSet( Common.ROOT_SET, nil, true )
    local set = catalog:createCollectionSet( Common.sessionTitle( s ), root, true )
    return {
        set   = set,
        all   = catalog:createCollection( Common.ALL_NAME, set, true ),
        picks = catalog:createCollection( Common.PICKS_NAME, set, true ),
        final = catalog:createCollection( Common.FINAL_NAME, set, true ),
    }
end

local function findPreset( name )
    name = Common.trim( name )
    if name == '' then return nil end
    for _, folder in ipairs( LrApplication.developPresetFolders() ) do
        for _, preset in ipairs( folder:getDevelopPresets() ) do
            if preset:getName() == name then return preset end
        end
    end
    return nil
end

--- Files in the session's RAW folder (and JPG-only frames when there is no RAW) that
--- Lightroom doesn't have yet. Must run in an async task.
function Common.filesToImport( catalog, s )
    local p = Common.prefs()
    local out, rawStems = {}, {}
    if s.raw_dir and LrFileUtils.exists( s.raw_dir ) then
        for path in LrFileUtils.files( s.raw_dir ) do
            if Common.isRawPath( path ) then
                rawStems[ Common.stem( path ) ] = true
                if not catalog:findPhotoByPath( path ) then out[ #out + 1 ] = path end
            end
        end
    end
    if p.importJpgWithoutRaw and s.jpg_dir and LrFileUtils.exists( s.jpg_dir ) and next( rawStems ) == nil then
        -- RAW transfer is off for this shoot: bring in the JPEGs so picks still have something to flag.
        for path in LrFileUtils.files( s.jpg_dir ) do
            local ext = ( LrPathUtils.extension( path ) or '' ):lower()
            if ( ext == 'jpg' or ext == 'jpeg' ) and not catalog:findPhotoByPath( path ) then out[ #out + 1 ] = path end
        end
    end
    table.sort( out )
    return out
end

--- Import files in place (no copy), tag them with the shoot, file them in collections.
--- Returns number added, error message or nil.
function Common.importSession( s, quiet )
    local catalog = LrApplication.activeCatalog()
    local files = Common.filesToImport( catalog, s )
    if #files == 0 then return 0 end
    local preset = findPreset( Common.prefs().developPreset )
    local added = 0
    local ok, err = LrTasks.pcall( function()
        catalog:withWriteAccessDo( 'Tweller Studio: import ' .. Common.sessionTitle( s ), function()
            local cols = Common.ensureCollections( catalog, s )
            local photos = {}
            for _, path in ipairs( files ) do
                -- one unreadable file must not stop the rest
                local okAdd, photo = LrTasks.pcall( function() return catalog:addPhoto( path ) end )
                if not okAdd then
                    Common.log( 'could not add ' .. path .. ': ' .. tostring( photo ) )
                    photo = nil
                end
                if photo then
                    photo:setPropertyForPlugin( _PLUGIN, 'sessionCode', s.code or '' )
                    photo:setPropertyForPlugin( _PLUGIN, 'frame', Common.stem( path ) )
                    if preset then photo:applyDevelopPreset( preset, _PLUGIN ) end
                    photos[ #photos + 1 ] = photo
                    added = added + 1
                end
            end
            if #photos > 0 then cols.all:addPhotos( photos ) end
        end, { timeout = 30 } )
    end )
    if not ok then
        Common.log( 'import failed: ' .. tostring( err ) )
        if not quiet then return added, tostring( err ) end
    end
    return added
end

-- ─────────────────────────────────────────── matching picks to photos

--- Photos this plug-in marked as belonging to a shoot. Lightroom only finds every
--- photo that has the field at all, so the shoot is picked out here.
function Common.photosOfShoot( catalog, code )
    local list = {}
    if not code or code == '' then return list end
    for _, ph in ipairs( catalog:findPhotosWithProperty( _PLUGIN.id, 'sessionCode' ) or {} ) do
        if ph:getPropertyForPlugin( _PLUGIN, 'sessionCode' ) == code then list[ #list + 1 ] = ph end
    end
    return list
end

--- Every catalog photo that could belong to the shoot: its RAW and JPG folders,
--- photos tagged with its code, and (optionally) the folders/collections selected
--- in the Library (for shoots imported from the card).
function Common.candidatePhotos( catalog, s, includeActiveSources )
    local seen, list = {}, {}
    local function add( photos )
        for _, ph in ipairs( photos or {} ) do
            local id = ph.localIdentifier
            if not seen[ id ] then seen[ id ] = true; list[ #list + 1 ] = ph end
        end
    end
    for _, dir in ipairs( { s.raw_dir, s.jpg_dir } ) do
        if dir and dir ~= '' then
            local folder = catalog:getFolderByPath( dir )
            if folder then add( folder:getPhotos( false ) ) end
        end
    end
    if s.code and s.code ~= '' then
        add( Common.photosOfShoot( catalog, s.code ) )
    end
    if includeActiveSources then
        for _, src in ipairs( catalog:getActiveSources() or {} ) do
            if type( src ) == 'table' and src.getPhotos then
                local okp, photos = LrTasks.pcall( function() return src:getPhotos() end )
                if okp then add( photos ) end
            end
        end
    end
    return list
end

--- frame → best photo (RAW over JPG/edits).
function Common.indexByFrame( photos, frames )
    local best = {}
    for _, ph in ipairs( photos ) do
        local name = ph:getFormattedMetadata( 'fileName' ) or ''
        local stem = Common.stem( name )
        local isRaw = Common.isRawPath( name )
        for _, frame in ipairs( frames ) do
            if Common.matchesFrame( stem, frame ) then
                local cur = best[ frame ]
                local exact = ( stem == frame:upper() )
                local score = ( isRaw and 2 or 0 ) + ( exact and 1 or 0 )
                if not cur or score > cur.score then best[ frame ] = { photo = ph, score = score } end
            end
        end
    end
    local out = {}
    for frame, v in pairs( best ) do out[ frame ] = v.photo end
    return out
end

function Common.alert( title, message, style )
    LrDialogs.message( title, message, style or 'info' )
end

return Common
