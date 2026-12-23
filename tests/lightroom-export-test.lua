-- Runs the export in TwellerBookingsExport.lua against a stand-in for the Lightroom SDK.
--   lua5.1 tests/lightroom-export-test.lua   (from the repository root)
local DIR = 'lightroom-plugin/TwellerBookings.lrplugin/'
local fails = 0
local function ok( c, m ) print( ( c and 'PASS ' or 'FAIL ' ) .. m ); if not c then fails = fails + 1 end end
local tmp = os.tmpname()
local posts, message, stored, active
local lib = {
    LrLogger = function() return { enable = function() end, trace = function() end } end,
    LrHttp = {
        post = function( url, body )
            posts[#posts + 1] = url
            return '{"ok":true,"proof_id":' .. #posts .. ( stored[#posts] and ',"stored":"' .. stored[#posts] .. '"' or '' ) .. '}', { status = 200 }
        end,
        get = function( url )
            if url:find( '/automation/storage', 1, true ) then return active == nil and '{"code":"rest_no_route"}' or '{"ok":true,"active":' .. tostring( active ) .. '}', { status = 200 } end
            return '{"ok":true}', { status = 200 }
        end,
    },
    LrPathUtils = { leafName = function( p ) return ( p:match( '[^/]+$' ) ) end, child = function( a, b ) return a .. '/' .. b end },
    LrFileUtils = { delete = function() end, createAllDirectories = function() end, copy = function() end },
    LrDialogs = { message = function( _, m ) message = m end },
    LrTasks = { pcall = pcall },
    LrPrefs = { prefsForPlugin = function() return {} end },
}
function import( n ) return lib[n] or setmetatable( {}, { __index = function() return function() end end } ) end
local provider = dofile( DIR .. 'TwellerBookingsExport.lua' )
local function export( target, where, on )
    posts, message, stored, active = {}, nil, where, on
    local fh = io.open( tmp, 'wb' ); fh:write( 'jpeg' ); fh:close()
    local photo = { getFormattedMetadata = function() return 'DSC_1.NEF' end, getRawMetadata = function() return 'uuid' end }
    local list = {}
    for i = 1, #where do list[i] = { photo = photo, waitForRender = function() return true, tmp end, uploadFailed = function() end } end
    provider.processRenderedPhotos( {}, {
        exportSession = { countRenditions = function() return #where end },
        propertyTable = { siteUrl = 'https://example.com', apiKey = 'k', sessionCode = 'TW-1', uploadTarget = target },
        renditions = function() local i = 0; return function() i = i + 1; if list[i] then return i, list[i] end end end,
        configureProgress = function() return { setPortionComplete = function() end, setCaption = function() end } end,
    } )
end
export( 'culling', { 'bucket', 'bucket' }, true )
ok( #posts == 2 and posts[1]:find( '/culling/TW-1/upload', 1, true ) and message:find( 'All 2 photos uploaded', 1, true ), 'culling photos upload' )
ok( not message:find( 'for now', 1, true ), 'nothing extra is said when they reach the storage' )
export( 'culling', { 'bucket', 'server' }, true )
ok( message:find( 'for now: 1.', 1, true ), 'photos still on the website are mentioned' )
export( 'gallery', { 'server', 'server' }, false )
ok( not message:find( 'for now', 1, true ), 'not mentioned when no storage is in use' )
export( 'culling', { false, false }, nil )
ok( message:find( 'All 2 photos uploaded', 1, true ) and not message:find( 'for now', 1, true ), 'works with an older website plugin' )
os.remove( tmp )
print( fails == 0 and 'ALL PASS' or fails .. ' FAILED' )
os.exit( fails == 0 and 0 or 1 )
