-- Runs GetRaws.lua against a stand-in for the Lightroom SDK, saving real files.
--   lua5.1 tests/lightroom-raws-test.lua   (from the repository root)
local DIR = 'lightroom-plugin/TwellerBookings.lrplugin/'
package.path = DIR .. '?.lua;' .. package.path
local fails = 0
local function ok( c, m ) print( ( c and 'PASS ' or 'FAIL ' ) .. m ); if not c then fails = fails + 1 end end

local BASE = os.tmpname(); os.remove( BASE ); os.execute( 'mkdir -p "' .. BASE .. '"' )
local function read( p ) local f = io.open( p, 'rb' ); if not f then return nil end; local b = f:read( '*a' ); f:close(); return b end
local function files() local p = io.popen( 'cd "' .. BASE .. '" && find . -type f | sort' ); local o = p:read( '*a' ); p:close(); return o end

-- The catalog
local gate, sets, known, active, refuse = false, {}, {}, nil, nil
local function named( key, name )
    local n = { key = key, name = name, kids = {}, photos = {} }
    function n:getName() return self.name end
    function n:getChildCollectionSets() return self.kids end
    function n:getChildCollections() return self.kids end
    function n:addPhotos( l ) assert( gate ); for _, p in ipairs( l ) do self.photos[p.path:match( '[^/]+$' )] = true end end
    return n
end
local root = named( '', '' )
local function make( _, n, parent, prior )
    assert( gate and prior )
    parent = parent or root
    for _, k in ipairs( parent.kids ) do if k.name == n then return k end end
    local c = named( parent.key .. '/' .. n, n ); parent.kids[#parent.kids + 1] = c; sets[c.key] = c; return c
end
local catalog = {
    createCollectionSet = make, createCollection = make,
    getChildCollectionSets = function() return root.kids end,
    findPhotoByPath = function( _, p ) return known[p] end,
    addPhoto = function( _, p ) assert( gate and not known[p] and read( p ) ); if refuse and p:find( refuse, 1, true ) then error( 'unsupported' ) end; known[p] = { path = p }; return known[p] end,
    withWriteAccessDo = function( _, _, f ) gate = true; f(); gate = false end,
    setActiveSources = function( _, s ) active = s end,
}

local prefs, message, asked, panels, posts, gets, stopAt, web = { siteUrl = 'https://x.test/', apiKey = 'k' }, nil, nil, 0, {}, {}, nil, {}
local at = 0
local sdk = {
    LrApplication = { activeCatalog = function() return catalog end },
    LrDialogs = {
        message = function( _, m ) message = m end,
        confirm = function( a, b ) asked = a .. '\n' .. b; return 'ok' end,
        runOpenPanel = function() panels = panels + 1; return { BASE } end,
    },
    LrFileUtils = {
        exists = function( p ) return os.rename( p, p ) and true or false end,
        fileAttributes = function( p ) return { fileSize = #read( p ) } end,
        createAllDirectories = function( p ) return os.execute( 'mkdir -p "' .. p .. '"' ) end,
        move = function( a, b ) return os.rename( a, b ) end,
        delete = function( p ) return os.remove( p ) end,
    },
    LrFunctionContext = { callWithContext = function( _, f ) f( {} ) end },
    LrHttp = {
        get = function( u, h ) gets[#gets + 1] = u; local r = web[u]; if not r then return nil, { status = 404 } end; return r[1], { status = r[2] or 200 } end,
        post = function( u, b ) posts[#posts + 1] = u .. ' ' .. b; return '{"ok":true}', { status = 200 } end,
    },
    LrLogger = function() return { enable = function() end, trace = function() end } end,
    LrPathUtils = { child = function( a, b ) return a .. '/' .. b end },
    LrPrefs = { prefsForPlugin = function() return prefs end },
    LrProgressScope = function() at = 0; return { setCancelable = function() end, setCaption = function() end, setPortionComplete = function( _, n ) at = n end, isCanceled = function() return stopAt ~= nil and at >= stopAt end, done = function() end } end,
    LrTasks = { pcall = pcall, startAsyncTask = function( f ) f() end },
    LrView = {},
}
function import( n ) return assert( sdk[n], n ) end
local LIST = 'https://x.test/wp-json/tweller-flow-2/v1/raws'
local function run() message, asked, active, posts, gets = nil, nil, nil, {}, {}; dofile( DIR .. 'GetRaws.lua' ) end
local function photo( id, name, body, picked, size )
    web['https://b2/' .. id] = { body }
    return string.format( '{"id":%d,"name":"%s","size":%d,"picked":%s,"url":"https:\\/\\/b2\\/%d"}', id, name, size or #body, tostring( picked ), id )
end
local function client( code, name, day, photos ) return string.format( '{"code":"%s","client_name":"%s","session_date":"%s","photos":[%s]}', code, name, day, table.concat( photos, ',' ) ) end
local function list( clients ) web[LIST] = { '{"ok":true,"sessions":[' .. table.concat( clients, ',' ) .. ']}' } end

local A = ( 'raw\0\255\r\n' ):rep( 500 )
list { client( 'ZOE', 'Zo\\u00eb \\/ Sam?', '2026-12-20', { photo( 1, 'DSC00001.ARW', A .. '1', true ), photo( 2, 'DSC00002.ARW', A .. '2', false ), photo( 3, 'DSC00003.ARW', A, true, 99999 ) } ),
    client( 'OMAR', 'Omar Ali', '2026-12-21', { photo( 4, 'DSC00001.ARW', A .. '4', false ) } ) }
run()
local Z, O = BASE .. '/2026-12-20 Zoe Sam/', BASE .. '/2026-12-21 Omar Ali/'
ok( gets[1] == LIST and asked:find( 'Get 4 RAW files', 1, true ) and panels == 1, 'asks the website, then where to save, then to go ahead' )
ok( read( Z .. 'DSC00001.ARW' ) == A .. '1' and read( Z .. 'DSC00002.ARW' ) == A .. '2' and read( O .. 'DSC00001.ARW' ) == A .. '4', 'files are the same byte for byte, in a folder for each client' )
ok( not files():find( 'DSC00003' ) and not files():find( '%.part' ) and message:find( 'DSC00003.ARW arrived incomplete', 1, true ), 'an incomplete one is not kept, and is reported' )
local K = '/Tweller RAWs/Zo\195\171 / Sam?, 2026-12-20/'
ok( sets[K .. 'Everything'].photos['DSC00002.ARW'] and sets[K .. "Client's picks"].photos['DSC00001.ARW'] and not sets[K .. "Client's picks"].photos['DSC00002.ARW'], 'imported, with the picks apart' )
ok( posts[1] == LIST .. '/ZOE/got ids=1,2' and posts[2] == LIST .. '/OMAR/got ids=4', 'tells the website which came in, without the incomplete one' )
ok( active and #active == 2 and active[1].name == "Client's picks" and active[2].name == 'Everything', 'opens them' )

run()
ok( panels == 1 and #gets == 2, 'again: same folder, and what is there is not downloaded again' )
stopAt = 1
list { client( 'KIM', 'Kim', '2026-12-22', { photo( 5, 'A.ARW', A, true ), photo( 6, 'B.ARW', A, true ) } ) }
run(); stopAt = nil
ok( posts[1] == LIST .. '/KIM/got ids=5' and message:find( 'Stopped', 1, true ), 'stopped midway: what came in is kept' )
list { client( 'LEE', 'Lee', '2026-12-22', { photo( 7, 'BAD.ARW', A, true ), photo( 8, 'GONE.ARW', A, true ) } ) }; web['https://b2/8'] = nil; refuse = 'BAD'
run()
ok( #posts == 0 and message:find( 'could not import it', 1, true ) and message:find( 'GONE.ARW could not be downloaded (HTTP 404)', 1, true ), 'not imported or not found: said so, and offered again next time' )
list {}; run(); ok( message:find( 'No new RAW files' ), 'nothing waiting' )
web[LIST] = { '<html>', 500 }; run(); ok( message:find( 'Could not read' ), 'website error is explained' )
web[LIST] = { '{}', 403 }; run(); ok( message:find( 'API key' ) and prefs.apiKey == '', 'wrong key is asked for again' )
os.execute( 'rm -r "' .. BASE .. '"' )
print( fails == 0 and 'ALL PASS' or fails .. ' FAILED' ); os.exit( fails == 0 and 0 or 1 )
