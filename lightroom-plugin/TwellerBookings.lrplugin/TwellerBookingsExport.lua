--[[
    Tweller Bookings — Auto Upload plugin for Lightroom Classic

    Exports photos straight from Lightroom to the Tweller Bookings WP
    gallery (no watcher needed). Supports:
      - Finding the shoot by client name as you type
      - Naming an album's files after the shoot code, at quality 100
      - Creating a session on the fly for last-minute / walk-in shoots
      - Optional local export copy
      - Auto-advancing the session to "delivered" (sends the delivery email)
      - 3.0: website + API key default to the plug-in settings, the shoot
        defaults to the one open in Tweller Studio, auth travels in an
        X-Tweller-Key header, and a gallery export reports any client pick
        that still isn't delivered.
]]

local LrView          = import 'LrView'
local LrHttp          = import 'LrHttp'
local LrPathUtils     = import 'LrPathUtils'
local LrFileUtils     = import 'LrFileUtils'
local LrDialogs       = import 'LrDialogs'
local LrTasks         = import 'LrTasks'
local LrLogger        = import 'LrLogger'
local LrStringUtils   = import 'LrStringUtils'
local LrColor         = import 'LrColor'
local LrPrefs         = import 'LrPrefs'
local LrApplication   = import 'LrApplication'
local LrDate          = import 'LrDate'
local Json            = require 'Json'

local Common          = require 'Common'

local logger = LrLogger( 'TwellerBookings' )
logger:enable( 'logfile' )

--------------------------------------------------------------------------------
-- Helpers
--------------------------------------------------------------------------------

local function log( msg )
    logger:trace( msg )
end

local function trim( s )
    return s and s:match( "^%s*(.-)%s*$" ) or ""
end

local function urlencode( s )
    if not s then return "" end
    s = tostring( s )
    s = s:gsub( "([^%w%-%.%_%~])", function( c )
        return string.format( "%%%02X", string.byte( c ) )
    end )
    return s
end

--- UTF-8 bytes for a \uXXXX code point (BMP is all a name ever needs).
local function utf8char( n )
    if n < 0x80 then return string.char( n ) end
    if n < 0x800 then
        return string.char( 0xC0 + math.floor( n / 64 ), 0x80 + n % 64 )
    end
    return string.char( 0xE0 + math.floor( n / 4096 ), 0x80 + math.floor( n / 64 ) % 64, 0x80 + n % 64 )
end

--- Undo JSON string escapes. WordPress sends "/" as "\/" and accented
--- letters as "\u00e9"; showing those raw is where the stray backslash in
--- names like "BEAZER\/SUPERNORMAL" came from.
local function jsonUnescape( s )
    s = s:gsub( '\\u(%x%x%x%x)', function( hex ) return utf8char( tonumber( hex, 16 ) ) end )
    return ( s:gsub( '\\(.)', { ['/'] = '/', ['"'] = '"', ['\\'] = '\\', n = '\n', r = '', t = ' ', b = '', f = '' } ) )
end

--- JSON string value extractor: handles escaped quotes inside the value and
--- returns it decoded.
local function jsonValue( json, key )
    if not json then return nil end
    local _, stop = json:find( '"' .. key .. '"%s*:%s*"' )
    if not stop then return nil end
    local i, parts = stop + 1, {}
    while i <= #json do
        local c = json:sub( i, i )
        if c == '\\' then
            parts[#parts + 1] = json:sub( i, i + 1 )
            i = i + 2
        elseif c == '"' then
            return jsonUnescape( table.concat( parts ) )
        else
            parts[#parts + 1] = c
            i = i + 1
        end
    end
    return nil
end

local function jsonBool( json, key )
    if not json then return false end
    return json:match( '"' .. key .. '"%s*:%s*true' ) ~= nil
end

--- API base for the Tweller Bookings WP plugin
local function apiBase( siteUrl )
    return siteUrl:gsub( "/+$", "" ) .. "/wp-json/tweller-flow-2/v1"
end

--- Resolve the site's canonical URL (www vs non-www, http vs https).
--- POST requests don't survive redirects (they get converted to GET and
--- WordPress replies "no route"), so uploads must hit the final URL directly.
local function resolveSiteUrl( siteUrl )
    local entered = siteUrl:gsub( "/+$", "" )
    local body = LrHttp.get( entered .. "/wp-json/", nil, 15 )
    if body then
        local url = body:match( '"url"%s*:%s*"([^"]-)"' )
        if url then
            url = url:gsub( '\\/', '/' ):gsub( "/+$", "" )
            if url:match( "^https?://" ) then
                -- Never downgrade to http: WordPress sometimes reports an
                -- http:// home URL even though the site serves https, and an
                -- http POST gets redirected to https and turned into a GET.
                if entered:match( "^https://" ) then
                    url = url:gsub( "^http://", "https://" )
                end
                log( "Resolved canonical site URL: " .. url )
                return url
            end
        end
    end
    log( "Could not resolve canonical URL, using as entered: " .. entered )
    return entered
end

--------------------------------------------------------------------------------
-- The shoot list
--------------------------------------------------------------------------------

local LIST_LIMIT = 300        -- the website sends at most this many at once
local shoots     = {}         -- every shoot known to the open dialog
local shootByCode = {}
local photoDay   = nil        -- the day the chosen photos were taken, YYYY-MM-DD
local typing     = 0          -- goes up with every key, so only the last one asks the website
local loading    = 0
local loaded     = false      -- until then the list says it is loading, or what went wrong

local MONTHS = { 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec' }

local function niceDate( day )
    local y, m, d = tostring( day or '' ):match( '^(%d%d%d%d)%-(%d%d)%-(%d%d)' )
    if not y or not MONTHS[tonumber( m )] then return 'no date' end
    return tonumber( d ) .. ' ' .. MONTHS[tonumber( m )] .. ' ' .. y
end

local function dayTime( day )
    local y, m, d = tostring( day or '' ):match( '^(%d%d%d%d)%-(%d%d)%-(%d%d)' )
    return y and os.time { year = tonumber( y ), month = tonumber( m ), day = tonumber( d ), hour = 12 }
end

--- Albums are named after the shoot; proofs and previews keep the camera's
--- names, because the client's choices are matched to the photos by name.
local function isAlbum( target )
    return target ~= 'culling' and target ~= 'previews'
end

local function albumBase( code, target )
    code = trim( code ):gsub( '[^%w%-_]', '' )
    if code == '' then return nil end
    return code .. ( target == 'originals' and '-Original' or '' )
end

local function albumName( base, number )
    return string.format( '%s-%03d.jpg', base, number )
end

--- Ask the website for shoots: all of them, or those matching a search.
--- Returns the rows, or nil and what went wrong.
local function fetchShoots( siteUrl, apiKey, search )
    local url = apiBase( siteUrl ) .. "/automation/sessions?range=all"
        .. ( search and "&search=" .. urlencode( search ) or "" )
        .. "&api_key=" .. urlencode( apiKey )
    local body, hdrs = LrHttp.get( url, {
        { field = "Authorization", value = "Bearer " .. apiKey },
        { field = "X-Tweller-Key", value = apiKey },
        { field = "Accept",        value = "application/json" },
    }, 30 )
    local status = hdrs and hdrs.status or 0
    if not body or body == "" then
        local errMsg = hdrs and hdrs.error and ( hdrs.error.errorCode or "network error" ) or "no response"
        return nil, "Could not reach the website (" .. tostring( errMsg ) .. ")."
    elseif status == 401 or status == 403 then
        return nil, "The website did not accept the API key (HTTP " .. status .. ")."
    elseif status >= 400 then
        return nil, "Website error (HTTP " .. status .. ")."
    end
    local rows = Json.decode( body )
    if type( rows ) ~= 'table' then
        log( "fetchShoots: unexpected reply " .. body:sub( 1, 300 ) )
        return nil, "The website sent something unexpected."
    end
    return rows
end

local function addShoots( rows )
    for _, row in ipairs( rows ) do
        local code, name = row.tracking_code, row.client_name
        if type( code ) == 'string' and code ~= '' and row.current_stage ~= 'cancelled' then
            local parts = { name or code, niceDate( row.session_date ) }
            if type( row.shoot ) == 'table' then
                if ( row.shoot.type or '' ) ~= '' then parts[#parts + 1] = row.shoot.type end
                if ( row.shoot.package or '' ) ~= '' then parts[#parts + 1] = row.shoot.package end
            elseif ( row.package_type or '' ) ~= '' then
                parts[#parts + 1] = row.package_type
            end
            local shoot = shootByCode[code]
            if not shoot then
                shoot = { code = code, order = #shoots + 1 }
                shoots[#shoots + 1] = shoot
                shootByCode[code] = shoot
            end
            shoot.day   = row.session_date
            shoot.title = table.concat( parts, '  ·  ' )
            shoot.words = ( shoot.title .. ' ' .. code .. ' ' .. ( row.client_email or '' ) ):lower()
        end
    end
end

--- The shoots that hold what was typed, nearest to the photos' own date first.
--- When none has it as typed, the words may be in any order ("doe jane").
local function matchingShoots( text )
    text = text:lower()
    local function holds( words, anyOrder )
        if not anyOrder then return words:find( text, 1, true ) end
        for word in text:gmatch( '%S+' ) do
            if not words:find( word, 1, true ) then return false end
        end
        return true
    end
    local from = dayTime( photoDay ) or os.time()
    for _, anyOrder in ipairs { false, true } do
        local found = {}
        for _, shoot in ipairs( shoots ) do
            if holds( shoot.words, anyOrder ) then
                local at = dayTime( shoot.day )
                found[#found + 1] = { shoot = shoot, far = at and math.abs( at - from ) or math.huge }
            end
        end
        table.sort( found, function( a, b )
            if a.far ~= b.far then return a.far < b.far end
            return a.shoot.order < b.shoot.order
        end )
        if #found > 0 then return found end
    end
    return {}
end

local function say( props, text )
    props.shootItems = { { title = text, value = '' } }
end

local function showShoots( props, searching )
    if not loaded then return end
    local text = trim( props.searchText )
    local items = {}
    for _, m in ipairs( matchingShoots( text ) ) do
        items[#items + 1] = { title = m.shoot.title, value = m.shoot.code }
    end
    props.pickedShoot = {}
    if #items > 0 then
        props.shootItems = items
    elseif searching then
        say( props, 'Searching...' )
    else
        say( props, text == '' and 'No shoots on the website yet.' or 'No shoot matches "' .. text .. '".' )
    end
end

--- Which shoot is chosen, and what its files will be called.
local function describe( props )
    local code, target = trim( props.sessionCode ), props.uploadTarget or 'gallery'
    local shoot = shootByCode[code]
    if shoot then
        props.chosenText = shoot.title
        -- A day either way is fine: a late shoot, or a camera on another time zone.
        local taken, booked = dayTime( photoDay ), dayTime( shoot.day )
        if taken and booked and math.abs( taken - booked ) > 36 * 3600 then
            props.chosenText = props.chosenText .. '\nCheck: these photos were taken on ' .. niceDate( photoDay ) .. '.'
        end
    elseif code == '' then
        props.chosenText = 'None yet. Click a shoot above.'
    else
        props.chosenText = #shoots > 0 and 'This code is not in the list. Check it, or search again.' or code
    end

    if isAlbum( target ) then
        local base = albumBase( code, target )
        if base then
            props.filesText = albumName( base, 1 ) .. ', ' .. albumName( base, 2 ) .. ' ...\nJPEG quality 100. Numbers carry on if the album already has photos.'
        elseif target == 'none' then
            props.filesText = 'Their own names, JPEG quality 100.\nPick a shoot to name them after it.'
        else
            props.filesText = 'Named after the shoot code once you pick the shoot.\nJPEG quality 100.'
        end
        props.LR_jpeg_quality = 1
    else
        props.filesText = 'Camera names are kept, so the client\'s choices match your photos.\nSent small, for choosing only.'
    end
end

local function loadShoots( props )
    local siteUrl, apiKey = trim( props.siteUrl ), trim( props.apiKey )
    loading = loading + 1
    if siteUrl == '' or apiKey == '' then
        say( props, 'Fill in the website URL and API key above to see your shoots.' )
        return
    end
    local mine = loading
    if #shoots == 0 then say( props, 'Loading your shoots...' ) end
    LrTasks.startAsyncTask( function()
        -- LrTasks.pcall (NOT plain pcall): LrHttp yields, and
        -- plain pcall can't cross a yield in Lightroom's Lua.
        local ok, rows, problem = LrTasks.pcall( fetchShoots, siteUrl, apiKey )
        if mine ~= loading then return end
        if ok and rows then
            shoots, shootByCode, loaded = {}, {}, true
            addShoots( rows )
            showShoots( props )
        else
            say( props, ( ok and problem or 'Error: ' .. tostring( rows ) ) .. ' Click Refresh to try again.' )
        end
        describe( props )
    end )
end

--- Shoots older than the newest 300 are looked up on the website itself.
local function searchFurther( props )
    typing = typing + 1
    local mine, text = typing, trim( props.searchText )
    if #shoots < LIST_LIMIT or #text < 2 then return end
    LrTasks.startAsyncTask( function()
        LrTasks.sleep( 0.4 )
        if mine ~= typing then return end
        local ok, rows = LrTasks.pcall( fetchShoots, trim( props.siteUrl ), trim( props.apiKey ), text )
        if mine ~= typing then return end
        if ok and rows then addShoots( rows ) end
        showShoots( props )
    end )
    return true
end

--- The day the selected photos were taken, so that day's shoot comes first.
local function findPhotoDay( props )
    LrTasks.startAsyncTask( function()
        local ok, day = LrTasks.pcall( function()
            local photo = LrApplication.activeCatalog():getTargetPhoto()
            if not photo then return nil end
            local text = photo:getRawMetadata( 'dateTimeOriginalISO8601' )   -- as the camera wrote it
            if text then return text:sub( 1, 10 ) end
            local at = photo:getRawMetadata( 'dateTimeOriginal' )
            return at and LrDate.timeToUserFormat( at, '%Y-%m-%d' )
        end )
        if ok and dayTime( day ) then
            photoDay = day
            showShoots( props )
            describe( props )
        end
    end )
end

--------------------------------------------------------------------------------
-- Export Service Provider
--------------------------------------------------------------------------------

local exportServiceProvider = {}

exportServiceProvider.supportsIncrementalPublish = false
-- File names are decided here, not in Lightroom's File Naming section.
exportServiceProvider.hideSections               = { 'exportLocation', 'fileNaming' }
exportServiceProvider.allowFileFormats           = { 'JPEG' }
exportServiceProvider.allowColorSpaces           = { 'sRGB' }
exportServiceProvider.hidePrintResolution        = true
exportServiceProvider.canExportVideo             = false

exportServiceProvider.exportPresetFields = {
    { key = 'siteUrl',         default = 'https://twellerstudios.com' },
    { key = 'apiKey',          default = '' },
    { key = 'sessionCode',     default = '' },
    { key = 'localExportDir',  default = '' },
    { key = 'uploadToSite',    default = true },
    { key = 'uploadTarget',    default = 'gallery' },  -- 'gallery' | 'culling' | 'previews' | 'originals' | 'none'
    { key = 'notifyCulling',   default = true },
    { key = 'offerOriginals',  default = false },
    { key = 'readyOriginals',  default = true },
    { key = 'advanceStage',    default = true },
    { key = 'galleryPassword', default = '' },
    -- New-session fields (for last-minute bookings)
    { key = 'newClientName',   default = '' },
    { key = 'newClientEmail',  default = '' },
    { key = 'newSessionDate',  default = '' },
    { key = 'newPackage',      default = 'mini' },
}

function exportServiceProvider.startDialog( propertyTable )
    shoots, shootByCode, photoDay, loaded = {}, {}, nil, false
    propertyTable.searchText, propertyTable.pickedShoot = '', {}
    -- Empty connection fields come from the plug-in settings (File > Plug-in Manager),
    -- and the shoot open in Tweller Studio is chosen already.
    local p = Common.prefs()
    if trim( propertyTable.siteUrl ) == '' or propertyTable.siteUrl == 'https://twellerstudios.com' then
        propertyTable.siteUrl = p.siteUrl
    end
    if trim( propertyTable.apiKey ) == '' then propertyTable.apiKey = p.apiKey end
    local open = Common.activeSession()
    if open and trim( open.code ) ~= '' and not open.code:match( '^LOCAL%-' ) and trim( propertyTable.sessionCode ) == '' then
        propertyTable.sessionCode = open.code
    end

    propertyTable:addObserver( 'searchText', function( props )
        showShoots( props, searchFurther( props ) )
    end )
    propertyTable:addObserver( 'pickedShoot', function( props, _, picked )
        if type( picked ) == 'table' then picked = picked[1] end
        if picked and picked ~= '' then props.sessionCode = picked end
    end )
    for _, key in ipairs { 'sessionCode', 'uploadTarget' } do
        propertyTable:addObserver( key, describe )
    end
    for _, key in ipairs { 'siteUrl', 'apiKey' } do
        propertyTable:addObserver( key, loadShoots )
    end

    describe( propertyTable )
    findPhotoDay( propertyTable )
    loadShoots( propertyTable )
end

--- Finished photos always go out at quality 100, named by processRenderedPhotos.
--- Culling proofs only need to be selection previews — force small,
--- light JPEGs so uploads are fast (the website compresses further
--- and applies the studio watermark).
function exportServiceProvider.updateExportSettings( exportSettings )
    exportSettings.LR_renamingTokensOn = false
    if isAlbum( exportSettings.uploadTarget ) then
        exportSettings.LR_format            = 'JPEG'
        exportSettings.LR_jpeg_quality      = 1
        exportSettings.LR_jpeg_useLimitSize = false
    end
    if exportSettings.uploadTarget == 'culling' then
        exportSettings.LR_format                    = 'JPEG'
        exportSettings.LR_jpeg_quality              = 0.6
        exportSettings.LR_size_doConstrain          = true
        exportSettings.LR_size_resizeType           = 'longEdge'
        exportSettings.LR_size_maxWidth             = 2048
        exportSettings.LR_size_maxHeight            = 2048
        exportSettings.LR_size_units                = 'pixels'
        exportSettings.LR_minimizeEmbeddedMetadata  = true
    elseif exportSettings.uploadTarget == 'previews' then
        -- White background set: low-res; the website adds the watermark.
        exportSettings.LR_format                    = 'JPEG'
        exportSettings.LR_jpeg_quality              = 0.75
        exportSettings.LR_size_doConstrain          = true
        exportSettings.LR_size_resizeType           = 'longEdge'
        exportSettings.LR_size_maxWidth             = 1200
        exportSettings.LR_size_maxHeight            = 1200
        exportSettings.LR_size_units                = 'pixels'
        exportSettings.LR_minimizeEmbeddedMetadata  = true
    end
end

function exportServiceProvider.sectionsForTopOfDialog( f, propertyTable )
    local bind = LrView.bind

    if propertyTable.shootItems == nil then say( propertyTable, 'Loading your shoots...' ) end
    if propertyTable.statusText == nil then
        propertyTable.statusText = ''
    end

    return {
        -- Connection Settings
        {
            title   = 'Tweller Bookings Connection',
            synopsis = function( props )
                if props.siteUrl and props.siteUrl ~= '' then
                    return props.siteUrl
                end
                return 'Not configured'
            end,

            f:row {
                f:static_text { title = 'Website URL:', width = 120, alignment = 'right' },
                f:edit_field {
                    value          = bind 'siteUrl',
                    width_in_chars = 40,
                    tooltip        = 'Your WordPress site URL (e.g., https://twellerstudios.com)',
                },
            },
            f:row {
                f:static_text { title = 'API Key:', width = 120, alignment = 'right' },
                f:password_field {
                    value          = bind 'apiKey',
                    width_in_chars = 40,
                    tooltip        = 'Automation API key from Tweller Bookings settings in WordPress',
                },
            },
        },

        -- Session selection
        {
            title = 'Session',
            synopsis = function( props )
                if props.sessionCode and props.sessionCode ~= '' then
                    return props.sessionCode
                end
                return 'No session selected'
            end,

            f:row {
                f:static_text { title = 'Search by name:', width = 120, alignment = 'right' },
                f:edit_field {
                    value          = bind 'searchText',
                    immediate      = true,   -- the list below follows every key
                    width_in_chars = 34,
                    tooltip        = 'Type part of the client\'s name. A date, email or shoot code works too.',
                },
                f:push_button { title = 'Refresh', action = function() loadShoots( propertyTable ) end },
            },
            f:row {
                f:static_text { title = '', width = 120 },
                f:simple_list {
                    value  = bind 'pickedShoot',
                    items  = bind 'shootItems',
                    width  = 430,
                    height = 170,
                },
            },
            f:row {
                f:static_text { title = 'Selected:', width = 120, alignment = 'right' },
                f:static_text { title = bind 'chosenText', width_in_chars = 50, height_in_lines = 2, font = '<system/bold>' },
            },
            f:row {
                f:static_text { title = 'Shoot Code:', width = 120, alignment = 'right' },
                f:edit_field {
                    value          = bind 'sessionCode',
                    width_in_chars = 34,
                    tooltip        = 'Filled in when you click a shoot. You can also type it.',
                },
            },

            f:separator { fill_horizontal = 1 },

            f:row {
                f:static_text { title = 'New session:', width = 120, alignment = 'right' },
                f:static_text { title = 'For last-minute shoots not booked on the website yet.', text_color = LrColor( 0.5, 0.5, 0.5 ) },
            },
            f:row {
                f:static_text { title = 'Client Name:', width = 120, alignment = 'right' },
                f:edit_field { value = bind 'newClientName', width_in_chars = 24 },
            },
            f:row {
                f:static_text { title = 'Client Email:', width = 120, alignment = 'right' },
                f:edit_field { value = bind 'newClientEmail', width_in_chars = 24, tooltip = 'Optional — needed for the delivery email' },
            },
            f:row {
                f:static_text { title = 'Date:', width = 120, alignment = 'right' },
                f:edit_field { value = bind 'newSessionDate', width_in_chars = 12, tooltip = 'YYYY-MM-DD (leave blank for today)' },
                f:static_text { title = 'Package:' },
                f:popup_menu {
                    value = bind 'newPackage',
                    items = {
                        { title = 'Mini Session',     value = 'mini' },
                        { title = 'Full Session',     value = 'full' },
                        { title = 'Extended Session', value = 'extended' },
                        { title = 'Event 1hr',        value = 'event_1hr' },
                        { title = 'Event 2hr',        value = 'event_2hr' },
                        { title = 'Event 3hr',        value = 'event_3hr' },
                        { title = 'Event 4hr',        value = 'event_4hr' },
                    },
                },
            },
            f:row {
                f:static_text { title = '', width = 120 },
                f:push_button {
                    title  = 'Create / Find Session',
                    action = function()
                        LrTasks.startAsyncTask( function()
                            local siteUrl = trim( propertyTable.siteUrl )
                            local apiKey  = trim( propertyTable.apiKey )
                            local name    = trim( propertyTable.newClientName )
                            if name == '' then
                                propertyTable.statusText = 'Enter a client name first.'
                                return
                            end
                            propertyTable.statusText = 'Creating session...'

                            -- Default to the LOCAL machine's date so the session
                            -- date matches your timezone, not the server's.
                            local sessionDate = trim( propertyTable.newSessionDate )
                            if sessionDate == '' then
                                sessionDate = os.date( '%Y-%m-%d' )
                            end

                            local url = apiBase( siteUrl ) .. "/automation/create-session"
                                .. "?client_name=" .. urlencode( name )
                                .. "&client_email=" .. urlencode( trim( propertyTable.newClientEmail ) )
                                .. "&session_date=" .. urlencode( sessionDate )
                                .. "&package_type=" .. urlencode( propertyTable.newPackage or 'mini' )
                                .. "&api_key=" .. urlencode( apiKey )
                            local body, hdrs = LrHttp.get( url, {
                                { field = "Authorization", value = "Bearer " .. apiKey },
                                { field = "X-Tweller-Key", value = apiKey },
                            }, 30 )
                            if body and jsonBool( body, 'ok' ) then
                                local code = jsonValue( body, 'tracking_code' )
                                propertyTable.sessionCode = code or ''
                                loadShoots( propertyTable )
                                if jsonBool( body, 'existing' ) then
                                    propertyTable.statusText = 'Found existing session: ' .. tostring( code ) .. ' (' .. sessionDate .. ')'
                                else
                                    propertyTable.statusText = 'Session created: ' .. tostring( code ) .. ' (' .. sessionDate .. ')'
                                end
                            else
                                local status = hdrs and hdrs.status or 0
                                propertyTable.statusText = 'Could not create session (HTTP ' .. tostring( status ) .. '). Check URL / API key.'
                                log( 'create-session failed: HTTP ' .. tostring( status ) .. ' ' .. tostring( body ) )
                            end
                        end )
                    end,
                },
            },
            f:row {
                f:static_text { title = '', width = 120 },
                f:static_text { title = bind 'statusText', width_in_chars = 50 },
            },
        },

        -- Where the photos go
        {
            title   = 'Send Photos To',
            synopsis = function( props )
                local t = props.uploadTarget
                local dest
                if t == 'culling' then
                    dest = 'Culling / selection portal'
                elseif t == 'previews' then
                    dest = 'White background set: previews to sell'
                elseif t == 'originals' then
                    dest = 'White background originals the client bought'
                elseif t == 'none' then
                    dest = 'Local export only'
                else
                    dest = 'Final client gallery'
                end
                if props.localExportDir and props.localExportDir ~= '' and t ~= 'none' then
                    dest = dest .. ' + local copy'
                end
                return dest
            end,

            f:row {
                f:static_text { title = 'Destination:', width = 120, alignment = 'right' },
                f:popup_menu {
                    value = bind 'uploadTarget',
                    items = {
                        { title = 'Final client gallery — finished, delivery-ready photos', value = 'gallery' },
                        { title = 'Culling / selection portal — proofs the client picks from', value = 'culling' },
                        { title = 'White background set — low-res previews the client can buy', value = 'previews' },
                        { title = 'White background originals — edited photos the client bought', value = 'originals' },
                        { title = "Don't upload — export to this computer only",            value = 'none' },
                    },
                    width_in_chars = 42,
                    tooltip = 'Final gallery = the finished album your client downloads.\nCulling portal = compressed, watermarked proofs your client uses to choose which photos get edited.',
                },
            },
            f:row {
                f:static_text { title = 'File names:', width = 120, alignment = 'right' },
                f:static_text { title = bind 'filesText', width_in_chars = 50, height_in_lines = 2 },
            },

            f:separator { fill_horizontal = 1 },

            -- ── Final gallery options ──
            f:row {
                visible = LrView.bind { key = 'uploadTarget', transform = function( v ) return v == 'gallery' end },
                f:static_text { title = '', width = 120 },
                f:checkbox {
                    value = bind 'advanceStage',
                    title = 'Mark session "delivered" when done (sends the delivery email to the client)',
                },
            },
            f:row {
                visible = LrView.bind { key = 'uploadTarget', transform = function( v ) return v == 'gallery' end },
                f:static_text { title = 'Gallery Password:', width = 120, alignment = 'right' },
                f:edit_field {
                    value          = bind 'galleryPassword',
                    width_in_chars = 20,
                    tooltip        = 'Optional password to protect the client gallery (leave blank for none)',
                },
            },

            -- ── Culling portal options ──
            f:row {
                visible = LrView.bind { key = 'uploadTarget', transform = function( v ) return v == 'culling' end },
                f:static_text { title = '', width = 120 },
                f:static_text {
                    title = 'Proofs are compressed and watermarked by the website, then kept in your photo storage.\nThe client sees them in the selection portal — never in the final gallery.',
                    text_color = LrColor( 0.5, 0.5, 0.5 ),
                    height_in_lines = 2,
                },
            },
            f:row {
                visible = LrView.bind { key = 'uploadTarget', transform = function( v ) return v == 'culling' end },
                f:static_text { title = '', width = 120 },
                f:checkbox {
                    value = bind 'notifyCulling',
                    title = 'Email the client that their selection gallery is ready (after upload)',
                },
            },

            -- ── White background set options ──
            f:row {
                visible = LrView.bind { key = 'uploadTarget', transform = function( v ) return v == 'previews' end },
                f:static_text { title = '', width = 120 },
                f:static_text {
                    title = 'Exported small, then watermarked along the bottom by the website.\nThe client picks and pays for the ones they want inside their album.',
                    text_color = LrColor( 0.5, 0.5, 0.5 ),
                    height_in_lines = 2,
                },
            },
            f:row {
                visible = LrView.bind { key = 'uploadTarget', transform = function( v ) return v == 'previews' end },
                f:static_text { title = '', width = 120 },
                f:checkbox {
                    value = bind 'offerOriginals',
                    title = 'Email the client the offer when done (their album must be live)',
                },
            },
            f:row {
                visible = LrView.bind { key = 'uploadTarget', transform = function( v ) return v == 'originals' end },
                f:static_text { title = '', width = 120 },
                f:static_text {
                    title = 'Goes into the client\'s album under "Originals", at the size set below.\nPhotos the client did not buy are left out.',
                    text_color = LrColor( 0.5, 0.5, 0.5 ),
                    height_in_lines = 2,
                },
            },
            f:row {
                visible = LrView.bind { key = 'uploadTarget', transform = function( v ) return v == 'originals' end },
                f:static_text { title = '', width = 120 },
                f:checkbox {
                    value = bind 'readyOriginals',
                    title = 'Email the client that their originals are ready (after upload)',
                },
            },

            f:separator { fill_horizontal = 1 },

            -- ── Local copy (applies to every destination) ──
            f:row {
                f:static_text { title = 'Local Folder:', width = 120, alignment = 'right' },
                f:edit_field {
                    value          = bind 'localExportDir',
                    width_in_chars = 35,
                    tooltip        = 'Also save the exported photos to this folder (leave blank to skip)',
                },
                f:push_button {
                    title  = 'Browse...',
                    action = function()
                        local dir = LrDialogs.runOpenPanel( {
                            title                   = 'Choose Export Folder',
                            canChooseFiles          = false,
                            canChooseDirectories    = true,
                            allowsMultipleSelection = false,
                        } )
                        if dir then
                            propertyTable.localExportDir = dir[1]
                        end
                    end,
                },
            },
        },
    }
end

--------------------------------------------------------------------------------
-- Export process
--------------------------------------------------------------------------------

function exportServiceProvider.processRenderedPhotos( functionContext, exportContext )
    local exportSession = exportContext.exportSession
    local propertyTable = exportContext.propertyTable
    local nPhotos       = exportSession:countRenditions()

    local siteUrl         = trim( propertyTable.siteUrl )
    local apiKey          = trim( propertyTable.apiKey )
    local sessionCode     = trim( propertyTable.sessionCode )
    local localDir        = trim( propertyTable.localExportDir )
    local uploadTarget    = propertyTable.uploadTarget or 'gallery'
    local uploadToSite    = ( uploadTarget ~= 'none' )
    local isCulling       = ( uploadTarget == 'culling' )
    local isPreviews      = ( uploadTarget == 'previews' )
    local isOriginals     = ( uploadTarget == 'originals' )
    local notifyCulling   = propertyTable.notifyCulling
    local advanceStage    = propertyTable.advanceStage
    local galleryPassword = trim( propertyTable.galleryPassword )

    -- Validate. On failure, skip all renditions so Lightroom shows our
    -- message instead of a generic "failed to export" error.
    local validationError = nil
    if uploadToSite and sessionCode == "" then
        validationError = "Please pick a shoot or create one first (Session section)."
    elseif uploadToSite and siteUrl == "" then
        validationError = "Please enter your website URL to upload photos."
    elseif not uploadToSite and localDir == "" then
        validationError = "Destination is set to local-only, but no Local Folder is chosen."
    end

    if validationError then
        for _, rendition in exportContext:renditions() do
            rendition:skipRender()
        end
        LrDialogs.message( "Tweller Bookings", validationError, "critical" )
        return
    end

    -- Uploads are POSTs and must not go through a www/https redirect
    if uploadToSite and siteUrl ~= "" then
        siteUrl = resolveSiteUrl( siteUrl )
    end

    local base = apiBase( siteUrl )

    -- "Get Purchased Originals" runs from a menu, where export settings are
    -- out of reach, so remember the connection for it.
    if uploadToSite then
        local prefs = LrPrefs.prefsForPlugin()
        prefs.siteUrl = siteUrl
        prefs.apiKey  = apiKey
    end

    -- Create local export subfolder: localDir/SESSION_CODE/
    local nameBase = isAlbum( uploadTarget ) and albumBase( sessionCode, uploadTarget ) or nil
    local localSessionDir = nil
    if localDir ~= "" then
        local subfolder = sessionCode ~= "" and sessionCode or os.date( "%Y-%m-%d Export" )
        localSessionDir = LrPathUtils.child( localDir, subfolder )
        LrFileUtils.createAllDirectories( localSessionDir )
    end

    local progressScope = exportContext:configureProgress {
        title = "Tweller Bookings: Exporting " .. nPhotos .. " photos",
    }

    local uploadedCount = 0
    local uploadedStems = {}
    local failedCount   = 0
    local onServerCount = 0   -- reached the website but not its photo storage yet
    local photoIndex    = 0
    local localNumber   = 0   -- numbering when the photos only go to this computer
    local firstError    = nil

    for i, rendition in exportContext:renditions { stopIfCanceled = true } do
        progressScope:setPortionComplete( photoIndex, nPhotos )
        photoIndex = photoIndex + 1

        local success, pathOrMessage = rendition:waitForRender()

        if not success then
            log( "Render failed: " .. tostring( pathOrMessage ) )
            failedCount = failedCount + 1
        else
            local renderedPath = pathOrMessage
            local fileName     = LrPathUtils.leafName( renderedPath )
            local sentName     = nameBase and albumName( nameBase, photoIndex ) or fileName

            -- The photo's name inside Lightroom (e.g. DSC_1234.NEF) — used
            -- for culling so XMP sidecars match the originals even when
            -- file renaming is enabled in the export dialog.
            local sourceName = fileName
            local okName, name = LrTasks.pcall( function()
                return rendition.photo:getFormattedMetadata( 'fileName' )
            end )
            if okName and type( name ) == 'string' and name ~= '' then
                sourceName = name
            end

            -- Lightroom's own id for the photo: ties a preview to this exact
            -- photo (or virtual copy) when the client buys it, and gives an
            -- album photo its old number back when it is exported again.
            local sourceId = ""
            if not isCulling then
                local okId, uuid = LrTasks.pcall( function()
                    return rendition.photo:getRawMetadata( 'uuid' )
                end )
                if okId and type( uuid ) == 'string' then sourceId = uuid end
            end

            -- 1. Upload to WordPress
            if uploadToSite and siteUrl ~= "" then
                local kind = isCulling and "proof" or isPreviews and "preview" or "photo"
                progressScope:setCaption( "Uploading " .. kind .. " " .. sentName .. " (" .. photoIndex .. "/" .. nPhotos .. ")" )

                local uploadUrl
                if isCulling then
                    uploadUrl = base .. "/culling/" .. sessionCode .. "/upload"
                elseif isPreviews then
                    uploadUrl = base .. "/originals/" .. sessionCode .. "/preview"
                else
                    uploadUrl = base .. "/photo-upload"
                end

                local fileContents = nil
                local fh = io.open( renderedPath, "rb" )
                if fh then
                    fileContents = fh:read( "*all" )
                    fh:close()
                end

                if fileContents then
                    local boundary = "----TwellerBookings" .. tostring( math.random( 100000, 999999 ) )
                    local body = ""

                    local function field( name, value )
                        body = body .. "--" .. boundary .. "\r\n"
                            .. 'Content-Disposition: form-data; name="' .. name .. '"\r\n\r\n'
                            .. value .. "\r\n"
                    end

                    if isPreviews then
                        field( "original_filename", sourceName )
                        field( "source_id", sourceId )
                    elseif not isCulling then
                        field( "session_code", sessionCode )
                        field( "name_by_code", "1" )   -- the website carries on the album's numbers
                        field( "source_name", sourceName )
                        field( "source_id", sourceId )
                        if isOriginals then
                            field( "category", "originals" )
                        end
                    else
                        body = body .. "--" .. boundary .. "\r\n"
                        body = body .. 'Content-Disposition: form-data; name="original_filename"\r\n\r\n'
                        body = body .. sourceName .. "\r\n"
                    end

                    -- API key in body (Authorization header may be stripped by hosts)
                    if apiKey ~= "" then
                        body = body .. "--" .. boundary .. "\r\n"
                        body = body .. 'Content-Disposition: form-data; name="api_key"\r\n\r\n'
                        body = body .. apiKey .. "\r\n"
                    end

                    -- Gallery password (only on first photo, final gallery only)
                    if uploadTarget == 'gallery' and photoIndex == 1 and galleryPassword ~= "" then
                        body = body .. "--" .. boundary .. "\r\n"
                        body = body .. 'Content-Disposition: form-data; name="gallery_password"\r\n\r\n'
                        body = body .. galleryPassword .. "\r\n"
                    end

                    body = body .. "--" .. boundary .. "\r\n"
                    body = body .. 'Content-Disposition: form-data; name="photo"; filename="' .. sentName .. '"\r\n'
                    body = body .. "Content-Type: image/jpeg\r\n\r\n"
                    body = body .. fileContents .. "\r\n"

                    body = body .. "--" .. boundary .. "--\r\n"

                    local headers = {
                        { field = "Content-Type",  value = "multipart/form-data; boundary=" .. boundary },
                        { field = "Authorization", value = "Bearer " .. apiKey },
                        { field = "X-Tweller-Key", value = apiKey },
                    }

                    -- Generous timeout: big JPEGs on slow connections
                    local respBody, respHdrs = LrHttp.post( uploadUrl, body, headers, "POST", 300 )
                    local status = respHdrs and respHdrs.status or 0

                    if respBody and jsonBool( respBody, "ok" ) then
                        uploadedCount = uploadedCount + 1
                        if jsonValue( respBody, "stored" ) == "server" then
                            onServerCount = onServerCount + 1
                        end
                        if nameBase then sentName = jsonValue( respBody, "filename" ) or sentName end
                        uploadedStems[ #uploadedStems + 1 ] = Common.stem( sourceName )
                        log( "Uploaded: " .. sourceName .. " as " .. sentName )
                    else
                        failedCount = failedCount + 1
                        local detail
                        if not respBody or respBody == "" then
                            local netErr = respHdrs and respHdrs.error and ( respHdrs.error.errorCode or "network error" ) or "no response"
                            detail = "Could not reach the website (" .. tostring( netErr ) .. ")"
                        else
                            local serverMsg = jsonValue( respBody, "message" ) or trim( respBody ):sub( 1, 150 )
                            detail = "HTTP " .. tostring( status ) .. ": " .. serverMsg
                        end
                        firstError = firstError or detail
                        rendition:uploadFailed( detail )
                        log( "Upload failed for " .. sourceName .. ": " .. detail )
                    end
                else
                    failedCount = failedCount + 1
                    firstError = firstError or ( "Could not read exported file: " .. renderedPath )
                    log( "Could not read file: " .. renderedPath )
                end
            end

            -- 2. Copy to local folder, under the same name as in the album
            if localSessionDir then
                local destPath = LrPathUtils.child( localSessionDir, sentName )
                if nameBase and not uploadToSite then
                    repeat
                        localNumber = localNumber + 1
                        destPath = LrPathUtils.child( localSessionDir, albumName( nameBase, localNumber ) )
                    until not LrFileUtils.exists( destPath )
                elseif nameBase then
                    destPath = LrFileUtils.chooseUniqueFileName( destPath )
                end
                local ok, err = LrTasks.pcall( function()
                    LrFileUtils.copy( renderedPath, destPath )
                end )
                if not ok then
                    log( "Local save failed: " .. tostring( err ) )
                end
            end

            LrFileUtils.delete( renderedPath )
        end
    end

    -- Advance the session stage automatically after a successful upload:
    --   - Culling proofs            -> mark selection gallery ready (optional client email)
    --   - "Mark delivered" checked  -> delivered (sends the delivery email)
    --   - otherwise                 -> uploaded  (gallery goes live, no email)
    local deliveredMsg = ""
    if isCulling and uploadToSite and uploadedCount > 0 and siteUrl ~= "" then
        if notifyCulling then
            progressScope:setCaption( "Notifying client (selection gallery ready)..." )
            local readyUrl = base .. "/culling/" .. sessionCode .. "/ready"
            local body = LrHttp.post( readyUrl, "api_key=" .. urlencode( apiKey ), {
                { field = "Content-Type",  value = "application/x-www-form-urlencoded" },
                { field = "Authorization", value = "Bearer " .. apiKey },
                { field = "X-Tweller-Key", value = apiKey },
            }, "POST", 30 )
            if body and jsonBool( body, "ok" ) then
                -- An older website does not say whether the email went.
                if body:find( '"emailed"%s*:%s*false' ) then
                    deliveredMsg = "\n\nSelection gallery is live, but the client was NOT emailed. Send them the link yourself, for example on WhatsApp."
                else
                    deliveredMsg = "\n\nSelection gallery is live — the client has been emailed to pick their photos."
                end
            else
                deliveredMsg = "\n\nWarning: proofs uploaded, but could not mark the selection gallery ready: " .. tostring( body )
                log( "Culling ready warning: " .. tostring( body ) )
            end
        else
            deliveredMsg = "\n\nProofs uploaded. Client NOT notified — send the selection email from the dashboard when ready."
        end
    elseif ( isPreviews or isOriginals ) and uploadedCount > 0 then
        -- The booking stage stays as it is; just the emails, if wanted.
        local wanted = ( isPreviews and propertyTable.offerOriginals ) or ( isOriginals and propertyTable.readyOriginals )
        if wanted then
            progressScope:setCaption( "Emailing the client..." )
            local body = LrHttp.post( base .. "/originals/" .. sessionCode .. ( isPreviews and "/offer" or "/ready" ), "api_key=" .. urlencode( apiKey ), {
                { field = "Content-Type",  value = "application/x-www-form-urlencoded" },
                { field = "Authorization", value = "Bearer " .. apiKey },
                { field = "X-Tweller-Key", value = apiKey },
            }, "POST", 30 )
            if body and jsonBool( body, "ok" ) then
                deliveredMsg = isPreviews and "\n\nThe client has been emailed the offer." or "\n\nThe client has been emailed that their originals are ready."
            else
                deliveredMsg = "\n\nThe client was NOT emailed: " .. ( body and jsonValue( body, "message" ) or "no answer from the website" )
                log( "Originals email warning: " .. tostring( body ) )
            end
        else
            deliveredMsg = "\n\nThe client was not emailed."
        end
    elseif uploadToSite and uploadedCount > 0 and siteUrl ~= "" then
        local targetStage = advanceStage and "delivered" or "uploaded"
        progressScope:setCaption( "Updating session status..." )

        local advanceUrl = base .. "/automation/advance"
            .. "?session_code=" .. urlencode( sessionCode )
            .. "&target_stage=" .. targetStage
            .. "&notes=" .. urlencode( uploadedCount .. " photos uploaded via Lightroom" )
            .. "&photo_count=" .. uploadedCount
            .. "&api_key=" .. urlencode( apiKey )

        local body = LrHttp.get( advanceUrl, {
            { field = "Authorization", value = "Bearer " .. apiKey },
            { field = "X-Tweller-Key", value = apiKey },
        }, 30 )
        if body and jsonBool( body, "ok" ) then
            if targetStage == "delivered" then
                if jsonBool( body, "notified" ) then
                    deliveredMsg = "\n\nSession marked delivered — delivery email sent to the client."
                else
                    deliveredMsg = "\n\nSession marked delivered. (No email sent — the session has no client email.)"
                end
            else
                deliveredMsg = "\n\nSession moved to \"Uploaded\" — the gallery is now live."
            end
        else
            deliveredMsg = "\n\nWarning: could not update session status: " .. tostring( body )
            log( "Stage advance warning: " .. tostring( body ) )
        end
    end

    -- Delivery check: are all of the client's picks in the gallery now?
    if uploadToSite and uploadTarget == 'gallery' and uploadedCount > 0 then
        local prefs = Common.prefs()
        if trim( prefs.apiKey ) == '' then -- first export before the plug-in settings were filled in
            prefs.apiKey, prefs.siteUrl = apiKey, siteUrl
        end
        local okSel, sel = LrTasks.pcall( Common.selections, sessionCode )
        if okSel and type( sel ) == 'table' and sel.submitted and sel.picks then
            local stems = {}
            for _, st in ipairs( uploadedStems ) do stems[ #stems + 1 ] = st end
            for _, st in ipairs( Common.galleryStems( sessionCode ) or {} ) do stems[ #stems + 1 ] = st end
            local missing = {}
            for _, pick in ipairs( sel.picks ) do
                local found = false
                for _, st in ipairs( stems ) do
                    if Common.matchesFrame( st, pick.frame ) then found = true; break end
                end
                if not found then missing[ #missing + 1 ] = pick.frame end
            end
            if #missing == 0 then
                deliveredMsg = deliveredMsg .. "\n\nAll " .. #sel.picks .. " photos the client chose are in the gallery."
            else
                deliveredMsg = deliveredMsg .. "\n\nStill missing " .. #missing .. " of the client's " .. #sel.picks .. " picks: "
                    .. table.concat( missing, ", ", 1, math.min( #missing, 15 ) ) .. ( #missing > 15 and " …" or "" )
            end
        end
    end

    -- Summary dialog — say what actually happened, where.
    local summary
    if uploadToSite then
        local destName = isCulling and "the culling / selection portal"
            or isPreviews and "the client's white background set"
            or isOriginals and "Originals in the client's album"
            or "the final client gallery"
        if uploadedCount == 0 then
            summary = "Upload FAILED — none of the " .. nPhotos .. " photos reached " .. destName .. "."
        elseif failedCount > 0 then
            summary = uploadedCount .. " of " .. nPhotos .. " photos uploaded to " .. destName .. " — " .. failedCount .. " failed."
        else
            summary = "All " .. uploadedCount .. " photos uploaded to " .. destName .. "."
        end
        if uploadedCount > 0 then
            summary = summary .. "\nWebsite: " .. siteUrl .. "  (session " .. sessionCode .. ")"
        end
    else
        summary = nPhotos - failedCount .. " photos exported to this computer."
    end

    -- Only worth saying when the website keeps its photos in a storage bucket.
    if onServerCount > 0 then
        local storage = LrHttp.get( base .. "/automation/storage?api_key=" .. urlencode( apiKey ), {
            { field = "Authorization", value = "Bearer " .. apiKey },
            { field = "X-Tweller-Key", value = apiKey },
        }, 30 )
        if storage and jsonBool( storage, "active" ) then
            summary = summary .. "\n\nOn the website for now: " .. onServerCount .. ". The photo storage could not be reached, so these will move there later."
        end
    end

    if localSessionDir then
        summary = summary .. "\n\nLocal copy: " .. localSessionDir
    end

    if failedCount > 0 and firstError then
        summary = summary .. "\n\nReason: " .. firstError
    end
    summary = summary .. deliveredMsg

    local dialogTitle, dialogStyle
    if uploadToSite and uploadedCount == 0 then
        dialogTitle, dialogStyle = "Tweller Bookings — Upload Failed", "critical"
    elseif failedCount > 0 then
        dialogTitle, dialogStyle = "Tweller Bookings — Completed With Errors", "warning"
    else
        dialogTitle, dialogStyle = "Tweller Bookings — Export Complete", "info"
    end
    LrDialogs.message( dialogTitle, summary, dialogStyle )
end

return exportServiceProvider
