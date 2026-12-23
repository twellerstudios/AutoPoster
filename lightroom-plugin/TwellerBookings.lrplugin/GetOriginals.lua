--[[
    Get Purchased Originals

    Asks the website which white background photos clients have paid for,
    finds them in this catalog and files them in collections:

        Tweller Originals
          Client name, 2026-12-20
            To edit and deliver    (paid, not in their album yet)
            Everything bought

    Run it again at any time: "To edit and deliver" is brought up to date.
]]

local LrApplication = import 'LrApplication'
local LrDate        = import 'LrDate'
local LrDialogs     = import 'LrDialogs'
local LrHttp        = import 'LrHttp'
local LrLogger      = import 'LrLogger'
local LrPrefs       = import 'LrPrefs'
local LrTasks       = import 'LrTasks'
local LrView        = import 'LrView'
local Json          = require 'Json'

local logger = LrLogger( 'TwellerBookings' )
logger:enable( 'logfile' )

local TITLE = 'Get Purchased Originals'
local DAY   = 86400

local function stem( name )
    return ( tostring( name or '' ):gsub( '%.%w+$', '' ) ):lower()
end

--- Taken on the shoot date, give or take a day for a camera clock that is off.
local function takenOn( photo, day )
    local ok, t = LrTasks.pcall( function() return photo:getRawMetadata( 'dateTimeOriginal' ) end )
    if not ok or type( t ) ~= 'number' then return false end
    for _, shift in ipairs( { 0, -DAY, DAY } ) do
        if LrDate.timeToUserFormat( t + shift, '%Y-%m-%d' ) == day then return true end
    end
    return false
end

local function raw( photo, key )
    local ok, v = LrTasks.pcall( function() return photo:getRawMetadata( key ) end )
    return ok and v or nil
end

--- The catalog photo for a purchase, or nil and why not.
local function findPhoto( catalog, item, day )
    if item.source_id and item.source_id ~= '' then
        local ok, photo = LrTasks.pcall( function() return catalog:findPhotoByUuid( item.source_id ) end )
        if ok and photo then return photo end
    end

    -- Uploaded from the phone, or from another catalog: go by the filename.
    local want = stem( item.name )
    if want == '' then return nil, 'has no filename' end
    local ok, found = LrTasks.pcall( function()
        return catalog:findPhotos { searchDesc = { criteria = 'filename', operation = 'all', value = want } }
    end )
    if not ok then
        logger:trace( 'findPhotos failed: ' .. tostring( found ) )
        return nil, 'could not be searched for'
    end
    local named, dated = {}, {}
    for _, p in ipairs( found or {} ) do
        local okName, name = LrTasks.pcall( function() return p:getFormattedMetadata( 'fileName' ) end )
        if okName and stem( name ) == want and not raw( p, 'isVirtualCopy' ) then
            named[#named + 1] = p
            if takenOn( p, day ) then dated[#dated + 1] = p end
        end
    end
    if #named == 0 then return nil, 'is not in this catalog' end
    -- Cameras reuse filenames, so a photo from another day is not a match.
    if #dated == 0 then return nil, 'is in this catalog, but not from the shoot date' end
    if #dated > 1 then
        local raws = {}
        for _, p in ipairs( dated ) do
            local kind = raw( p, 'fileFormat' )
            if kind == 'RAW' or kind == 'DNG' then raws[#raws + 1] = p end
        end
        if #raws == 1 then return raws[1] end
        return nil, 'matches ' .. #dated .. ' photos'
    end
    return dated[1]
end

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

local function fetch( prefs )
    local url = prefs.siteUrl:gsub( '/+$', '' ) .. '/wp-json/tweller-flow-2/v1/originals-purchases'
    local body, hdrs = LrHttp.get( url, {
        { field = 'Authorization', value = 'Bearer ' .. prefs.apiKey },
        { field = 'X-Tweller-Key', value = prefs.apiKey },
        { field = 'Accept',        value = 'application/json' },
        { field = 'Cache-Control', value = 'no-cache' },
    }, 60 )
    local status = hdrs and hdrs.status or 0
    if status == 401 or status == 403 then
        prefs.apiKey = '' -- ask again next time
        return nil, 'The website did not accept the API key. Run this again to re-enter it.'
    end
    if status == 404 then return nil, 'The website needs the newer Tweller Bookings plugin (3.84.0 or later).' end
    local data = body and Json.decode( body )
    if type( data ) ~= 'table' or type( data.sessions ) ~= 'table' then
        logger:trace( 'originals-purchases: HTTP ' .. tostring( status ) .. ' ' .. tostring( body ):sub( 1, 300 ) )
        return nil, 'Could not read the orders from the website (HTTP ' .. tostring( status ) .. '). Check your connection and try again.'
    end
    return data.sessions
end

local function run()
    local prefs = connection()
    if not prefs then return end
    local sessions, err = fetch( prefs )
    if not sessions then
        LrDialogs.message( TITLE, err, 'critical' )
        return
    end
    if #sessions == 0 then
        LrDialogs.message( TITLE, 'No paid originals are waiting to be edited.', 'info' )
        return
    end

    local catalog, jobs, report = LrApplication.activeCatalog(), {}, {}
    for _, s in ipairs( sessions ) do
        local job = { name = s.client_name .. ', ' .. s.session_date, todo = {}, all = {} }
        local missing = {}
        for _, item in ipairs( s.photos ) do
            local photo, why = findPhoto( catalog, item, s.session_date )
            if photo then
                job.all[#job.all + 1] = photo
                if not item.delivered then job.todo[#job.todo + 1] = photo end
            elseif not item.delivered then
                missing[#missing + 1] = item.name .. ' ' .. why
            end
        end
        jobs[#jobs + 1] = job
        report[#report + 1] = s.client_name .. ( s.full_set and ' (full set)' or '' ) .. ': ' .. #job.todo .. ' to edit'
        for i, m in ipairs( missing ) do
            if i == 9 then report[#report + 1] = '    and ' .. ( #missing - 8 ) .. ' more not found'; break end
            report[#report + 1] = '    ' .. m
        end
    end

    local show = {}
    catalog:withWriteAccessDo( TITLE, function()
        local top = catalog:createCollectionSet( 'Tweller Originals', nil, true )
        for _, job in ipairs( jobs ) do
            if #job.all > 0 then
                local set  = catalog:createCollectionSet( job.name, top, true )
                local todo = catalog:createCollection( 'To edit and deliver', set, true )
                local all  = catalog:createCollection( 'Everything bought', set, true )
                -- Take out what has been delivered since last time.
                LrTasks.pcall( function() todo:removeAllPhotos() end )
                if #job.todo > 0 then
                    todo:addPhotos( job.todo )
                    show[#show + 1] = todo
                end
                all:addPhotos( job.all )
            end
        end
    end, { timeout = 30 } )

    if #show > 0 then LrTasks.pcall( function() catalog:setActiveSources( show ) end ) end
    LrDialogs.message( TITLE,
        table.concat( report, '\n' ) .. '\n\nLook under Collections > Tweller Originals. When they are edited, export with Tweller Bookings and choose "White background originals".',
        'info' )
end

LrTasks.startAsyncTask( function()
    local ok, err = LrTasks.pcall( run )
    if not ok then
        logger:trace( 'GetOriginals: ' .. tostring( err ) )
        LrDialogs.message( TITLE, 'Something went wrong: ' .. tostring( err ), 'critical' )
    end
end )
