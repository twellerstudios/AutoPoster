--[[
    Get RAW Files

    Brings the RAW files that were uploaded from the phone to this computer
    and imports them:

        <your folder>/2026-12-20 Client name/DSC00012.ARW

        Collections > Tweller RAWs
          Client name, 2026-12-20
            Client's picks
            Everything

    Run it again at any time: only new files are fetched. They stay in the
    photo storage until you remove them in the app or on the website.
]]

local LrApplication   = import 'LrApplication'
local LrDialogs       = import 'LrDialogs'
local LrFileUtils     = import 'LrFileUtils'
local LrFunctionContext = import 'LrFunctionContext'
local LrHttp          = import 'LrHttp'
local LrLogger        = import 'LrLogger'
local LrPathUtils     = import 'LrPathUtils'
local LrPrefs         = import 'LrPrefs'
local LrProgressScope = import 'LrProgressScope'
local LrTasks         = import 'LrTasks'
local LrView          = import 'LrView'
local Json            = require 'Json'

local logger = LrLogger( 'TwellerBookings' )
logger:enable( 'logfile' )

local TITLE = 'Get RAW Files'

--- Website address and key: remembered from the last upload, else asked for.
local function connection()
    local prefs = LrPrefs.prefsForPlugin()
    if ( prefs.siteUrl or '' ) ~= '' and ( prefs.apiKey or '' ) ~= '' then return prefs end
    prefs.siteUrl = prefs.siteUrl or 'https://twellerstudios.com'
    prefs.apiKey  = prefs.apiKey or ''
    local f, bind = LrView.osFactory(), LrView.bind
    local pressed = LrDialogs.presentModalDialog {
        title      = TITLE,
        actionVerb = 'Continue',
        contents   = f:column {
            bind_to_object = prefs,
            spacing = f:control_spacing(),
            f:static_text { title = 'Website URL' },
            f:edit_field { value = bind 'siteUrl', width_in_chars = 40, immediate = true },
            f:static_text { title = 'API Key (the one you use for uploads)' },
            f:password_field { value = bind 'apiKey', width_in_chars = 40, immediate = true },
        },
    }
    if pressed ~= 'ok' or ( prefs.apiKey or '' ) == '' then return nil end
    return prefs
end

local function address( prefs, path )
    return prefs.siteUrl:gsub( '/+$', '' ) .. '/wp-json/tweller-flow-2/v1/raws' .. ( path or '' )
end

local function headers( prefs )
    return {
        { field = 'Authorization', value = 'Bearer ' .. prefs.apiKey },
        { field = 'X-Tweller-Key', value = prefs.apiKey },
        { field = 'Accept',        value = 'application/json' },
        { field = 'Cache-Control', value = 'no-cache' },
    }
end

--- The files that have not been fetched yet, by client.
local function waiting( prefs )
    local body, hdrs = LrHttp.get( address( prefs ), headers( prefs ), 60 )
    local status = hdrs and hdrs.status or 0
    if status == 401 or status == 403 then
        prefs.apiKey = '' -- ask again next time
        return nil, 'The website did not accept the API key. Run this again to re-enter it.'
    end
    if status == 404 then return nil, 'The website needs the newer Tweller Bookings plugin (3.94.0 or later).' end
    local data = body and Json.decode( body )
    if type( data ) ~= 'table' or type( data.sessions ) ~= 'table' then
        logger:trace( 'raws: HTTP ' .. tostring( status ) .. ' ' .. tostring( body ):sub( 1, 300 ) )
        return nil, 'Could not read the list from the website (HTTP ' .. tostring( status ) .. '). Check your connection and try again.'
    end
    return data.sessions
end

--- Where the files go. Asked once, and again if that folder is not there.
local function folder( prefs )
    if ( prefs.rawFolder or '' ) ~= '' and LrFileUtils.exists( prefs.rawFolder ) then return prefs.rawFolder end
    local picked = LrDialogs.runOpenPanel {
        title = 'Where should the RAW files go? Each client gets a folder in it.',
        prompt = 'Use this folder',
        canChooseFiles = false,
        canChooseDirectories = true,
        canCreateDirectories = true,
        allowsMultipleSelection = false,
    }
    if not picked or not picked[1] then return nil end
    prefs.rawFolder = picked[1]
    return prefs.rawFolder
end

local PLAIN = 'AAAAAAACEEEEIIIIDNOOOOOxOUUUUYTsaaaaaaaceeeeiiiidnooooo-ouuuuyty'

--- A name that Windows and Mac both accept. Without accents: Lua cannot write to such a folder on Windows.
local function plain( name )
    local s = tostring( name or '' ):gsub( '\195([\128-\191])', function( c ) local i = c:byte() - 127; return PLAIN:sub( i, i ) end )
    s = s:gsub( '\226\128[\152\153]', "'" ):gsub( '[\128-\255]', '' )
    s = s:gsub( '[%c<>:"/\\|%?%*]', ' ' ):gsub( '%s+', ' ' ):gsub( '^ ', '' ):gsub( '[ %.]+$', '' )
    return s ~= '' and s or 'Client'
end

local function sizeOf( path )
    if not LrFileUtils.exists( path ) then return nil end
    local a = LrFileUtils.fileAttributes( path )
    return a and a.fileSize
end

--- One file, from the storage to `path`. Returns nil and the reason if it is not whole.
local function download( photo, path )
    if sizeOf( path ) == photo.size then return true end
    if LrFileUtils.exists( path ) then return nil, 'another file with this name is in the folder' end
    local body, hdrs = LrHttp.get( photo.url, nil, 600 )
    local status = hdrs and hdrs.status or 0
    if status ~= 200 or not body then
        logger:trace( photo.name .. ': HTTP ' .. tostring( status ) )
        return nil, 'could not be downloaded (HTTP ' .. tostring( status ) .. ')'
    end
    if #body ~= photo.size then return nil, 'arrived incomplete' end
    -- Under another name until it is whole, so a half file is never imported.
    local part = path .. '.part'
    local out, err = io.open( part, 'wb' )
    if not out then return nil, 'could not be saved: ' .. tostring( err ) end
    local wrote = out:write( body )
    out:close()
    if not wrote or sizeOf( part ) ~= photo.size then
        LrFileUtils.delete( part )
        return nil, 'could not be saved. Is the disk full?'
    end
    if not LrFileUtils.move( part, path ) then return nil, 'could not be given its name' end
    return true
end

--- Into the catalog, and into the client's collections.
local function import( catalog, s, got )
    local problems = {}
    catalog:withWriteAccessDo( TITLE, function()
        local top   = catalog:createCollectionSet( 'Tweller RAWs', nil, true )
        local set   = catalog:createCollectionSet( s.client_name .. ', ' .. s.session_date, top, true )
        local all   = catalog:createCollection( 'Everything', set, true )
        local every, picks = {}, {}
        for _, g in ipairs( got ) do
            local photo = catalog:findPhotoByPath( g.path )
            if not photo then
                local ok, added = LrTasks.pcall( function() return catalog:addPhoto( g.path ) end )
                photo = ok and added or nil
                if not photo then
                    logger:trace( 'addPhoto ' .. g.path .. ': ' .. tostring( added ) )
                    problems[#problems + 1] = g.photo.name .. ' was downloaded, but Lightroom could not import it'
                end
            end
            if photo then
                g.imported = true
                every[#every + 1] = photo
                if g.photo.picked then picks[#picks + 1] = photo end
            end
        end
        if #every > 0 then all:addPhotos( every ) end
        if #picks > 0 then catalog:createCollection( "Client's picks", set, true ):addPhotos( picks ) end
    end, { timeout = 60 } )
    return problems
end

--- Which collection to open: asked for by name, as new ones are only usable after they are saved.
local function find( catalog, s, name )
    for _, top in ipairs( catalog:getChildCollectionSets() ) do
        if top:getName() == 'Tweller RAWs' then
            for _, set in ipairs( top:getChildCollectionSets() ) do
                if set:getName() == s.client_name .. ', ' .. s.session_date then
                    for _, c in ipairs( set:getChildCollections() ) do if c:getName() == name then return c end end
                end
            end
        end
    end
end

local function size( bytes )
    if bytes >= 1e9 then return string.format( '%.1f GB', bytes / 1e9 ) end
    return string.format( '%.0f MB', math.max( 1, bytes / 1e6 ) )
end

local function run( context )
    local prefs = connection()
    if not prefs then return end
    local sessions, err = waiting( prefs )
    if not sessions then
        LrDialogs.message( TITLE, err, 'critical' )
        return
    end
    local total, bytes, lines = 0, 0, {}
    for _, s in ipairs( sessions ) do
        local b = 0
        for _, p in ipairs( s.photos ) do b = b + p.size end
        total, bytes = total + #s.photos, bytes + b
        lines[#lines + 1] = s.client_name .. ', ' .. s.session_date .. ': ' .. #s.photos .. ', ' .. size( b )
    end
    if total == 0 then
        LrDialogs.message( TITLE, 'No new RAW files are waiting. Upload them in the Tweller Bookings app: open the client, then RAW files.', 'info' )
        return
    end
    local base = folder( prefs )
    if not base then return end
    if LrDialogs.confirm( 'Get ' .. total .. ( total == 1 and ' RAW file' or ' RAW files' ) .. ', ' .. size( bytes ) .. '?',
        table.concat( lines, '\n' ) .. '\n\nThey go to ' .. base .. ' and into this catalog.', 'Get them' ) ~= 'ok' then return end

    local catalog = LrApplication.activeCatalog()
    local progress = LrProgressScope { title = TITLE, functionContext = context }
    progress:setCancelable( true )
    local done, report, show = 0, {}, {}

    for _, s in ipairs( sessions ) do
        if progress:isCanceled() then break end
        local dir = LrPathUtils.child( base, plain( s.session_date .. ' ' .. s.client_name ) )
        LrFileUtils.createAllDirectories( dir )
        local got, problems = {}, {}
        for _, p in ipairs( s.photos ) do
            if progress:isCanceled() then break end
            progress:setCaption( s.client_name .. ': ' .. p.name .. ' (' .. ( done + 1 ) .. ' of ' .. total .. ')' )
            local path = LrPathUtils.child( dir, plain( p.name ) )
            local ok, why = download( p, path )
            if ok then got[#got + 1] = { photo = p, path = path }
            else problems[#problems + 1] = p.name .. ' ' .. why end
            done = done + 1
            progress:setPortionComplete( done, total )
        end
        -- Client by client, so a stop or a lost connection keeps what came in.
        if #got > 0 then
            for _, m in ipairs( import( catalog, s, got ) ) do problems[#problems + 1] = m end
            local ids, picked = {}, false
            for _, g in ipairs( got ) do
                if g.imported then
                    ids[#ids + 1] = string.format( '%d', g.photo.id )
                    picked = picked or g.photo.picked
                end
            end
            if #ids > 0 then
                show[#show + 1] = find( catalog, s, picked and "Client's picks" or 'Everything' )
                local h = headers( prefs )
                h[#h + 1] = { field = 'Content-Type', value = 'application/x-www-form-urlencoded' }
                -- If this does not get through they are offered again, and found to be here already.
                LrHttp.post( address( prefs, '/' .. s.code .. '/got' ), 'ids=' .. table.concat( ids, ',' ), h )
            end
            report[#report + 1] = s.client_name .. ': ' .. #ids .. ' imported'
        elseif #problems > 0 then
            report[#report + 1] = s.client_name .. ': none imported'
        end
        for i, m in ipairs( problems ) do
            if i == 9 then report[#report + 1] = '    and ' .. ( #problems - 8 ) .. ' more'; break end
            report[#report + 1] = '    ' .. m
        end
    end
    local stopped = progress:isCanceled()
    progress:done()
    if #show > 0 then LrTasks.pcall( function() catalog:setActiveSources( show ) end ) end
    LrDialogs.message( TITLE,
        table.concat( report, '\n' ) .. ( stopped and '\n\nStopped. Run this again for the rest.' or '' ) .. '\n\nLook under Collections > Tweller RAWs.',
        'info' )
end

LrTasks.startAsyncTask( function()
    LrFunctionContext.callWithContext( 'GetRaws', function( context )
        local ok, err = LrTasks.pcall( run, context )
        if not ok then
            logger:trace( 'GetRaws: ' .. tostring( err ) )
            LrDialogs.message( TITLE, 'Something went wrong: ' .. tostring( err ), 'critical' )
        end
    end )
end )
