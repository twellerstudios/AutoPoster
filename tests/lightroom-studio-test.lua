-- The Tweller Studio side of the plug-in against a stand-in for the Lightroom SDK.
--   lua5.1 tests/lightroom-studio-test.lua   (from the repository root)
local DIR = 'lightroom-plugin/TwellerBookings.lrplugin/'
package.path = DIR .. '?.lua;' .. package.path
local fails = 0
local function ok( c, m ) print( ( c and 'PASS ' or 'FAIL ' ) .. m ); if not c then fails = fails + 1 end end
local prefs, said, names, sent = { apiKey = 'k', siteUrl = 'https://x.test' }, nil, '', nil
_PLUGIN = { id = 'p' }
local dir = os.tmpname(); os.remove( dir ); os.execute( 'mkdir -p ' .. dir .. '/.tweller-studio ' .. dir .. '/s' )
prefs.photosRoot = dir
local function put( name, text ) local f = io.open( dir .. '/' .. name, 'w' ); f:write( text ); f:close() end
put( '.tweller-studio/sessions.json', '{"sessions":[{"folder":"s","code":"20-Dec-Ann","client":"Ann","picks":["DSC00001","DSC00002"],"pipeline":{"status_file":"' .. dir .. '/s/st.json","edit_dir":"' .. dir .. '/s","send":true}}]}' )
put( '.tweller-studio/active.json', '{"folder":"s"}' )
local view = setmetatable( {}, { __index = function( _, kind ) return function( _, t ) if type( t ) == 'table' then t.kind = kind end return t or {} end end } )
local photo = {}
local col = { getPhotos = function() return { photo } end, addPhotos = function() end }
local function deep() return setmetatable( {}, { __index = function() return function() return col end end } ) end
local lib = {
    LrLogger = function() return { enable = function() end, trace = function() end } end,
    LrPrefs = { prefsForPlugin = function() return prefs end },
    LrColor = function() return {} end,
    LrPathUtils = { child = function( a, b ) return a .. '/' .. b end, leafName = function( p ) return p:match( '[^/]+$' ) end, extension = function( p ) return p:match( '%.([^.]*)$' ) end, getStandardFilePath = function() return '/nowhere' end },
    LrFileUtils = { exists = function( p ) local f = io.open( p ); if f then f:close(); return 'file' end return false end, delete = os.remove, move = os.rename, createAllDirectories = function() end },
    LrTasks = { pcall = pcall, startAsyncTask = function( fn ) fn() end, sleep = function() end },
    LrView = { bind = function( k ) return { bound = k } end },
    LrDialogs = { message = function( t, m ) said = t .. ' | ' .. tostring( m ) end, confirm = function( t, m ) said = t .. ' | ' .. m; return 'cancel' end },
    LrApplication = { activeCatalog = function() return { withWriteAccessDo = function( _, _, fn ) fn() end, getTargetPhotos = function() return {} end, getActiveSources = function() return {} end, createCollectionSet = function() return deep() end, createCollection = function() return col end, setActiveSources = function() end, findPhotos = function() return {} end, findPhotosWithProperty = function() return {} end } end },
    LrExportSession = function( t ) sent = t.exportSettings; return { doExportOnCurrentTask = function() end } end,
    LrHttp = { get = function( url )
        if url:find( '/selections', 1, true ) then return '{"ok":true,"submitted":true,"client_name":"Ann","picks":[{"frame":"DSC00001"},{"frame":"DSC00002"}]}', { status = 200 } end
        if url:find( '/gallery/20-Dec-Ann/filenames', 1, true ) then return names, { status = 200 } end
        return '{"code":"rest_no_route"}', { status = 404 }
    end },
}
function import( n ) return lib[n] or setmetatable( {}, { __index = function() return function() end end } ) end
package.loaded.StudioUI = { chooseSession = function() return { code = '20-Dec-Ann', client = 'Ann', date = '' }, {} end }

names = '{"ok":true,"count":2,"filenames":["20-Dec-Ann-001.jpg","DSC00001.jpg","20-Dec-Ann-002.jpg","DSC00002-christmas.jpg"]}'
dofile( DIR .. 'StudioCheck.lua' )
ok( said and said:find( 'Every pick is delivered', 1, true ) and said:find( '(2 photos online)', 1, true ), 'Check delivery knows photos named after the shoot' )
names = '{"ok":true,"count":1,"filenames":["20-Dec-Ann-001.jpg","DSC00001.jpg"]}'
said = nil
local fine, err = pcall( dofile, DIR .. 'StudioCheck.lua' )
ok( fine and said and said:find( '1 of 2 picks', 1, true ) and said:find( 'DSC00002', 1, true ), 'and says which one is missing ' .. tostring( err or '' ) )

local info = dofile( DIR .. 'PluginInfo.lua' )
prefs.autoImport = false
local props = {}
local sections = info.sectionsForTopOfDialog( view, props )
ok( props.photosRoot == dir and props.importJpgWithoutRaw == true and props.autoImport == false, 'settings open filled in' )
local tied = 0
for _, s in ipairs( sections ) do if s[1].bind_to_object == props and #s == 1 then tied = tied + 1 end end
ok( tied == 2 and #sections[1][1] == 3 and #sections[2][1] == 6, 'every settings row is tied to the settings' )
props.photosRoot, props.developPreset = '/new', nil
info.endDialog( props )
ok( prefs.photosRoot == '/new' and prefs.developPreset == '' and prefs.apiKey == 'k', 'and saved on closing' )
prefs.photosRoot = dir

local Common = require 'Common'
Common.ensureCollections = function() return { final = col, picks = col, all = col } end
require( 'Pipeline' ).step()
ok( sent and sent.LR_jpeg_quality == 1 and sent.sessionCode == '20-Dec-Ann' and sent.uploadTarget == 'gallery', 'Approve and send goes to the album at quality 100' )

local I = dofile( DIR .. 'Info.lua' )
local all = true
for _, m in ipairs( I.LrLibraryMenuItems ) do local f = io.open( DIR .. m.file ); if f then f:close() else all = false end end
ok( all and #I.LrLibraryMenuItems == 7 and I.VERSION.major == 3 and I.LrToolkitIdentifier == 'com.twellerstudios.lightroom.bookings', 'all seven menu items, same plug-in id' )
os.execute( 'rm -r ' .. dir )
print( fails == 0 and 'ALL PASS' or fails .. ' FAILED' ); os.exit( fails )
