-- Runs GetOriginals.lua against a stand-in for the Lightroom SDK.
--   lua5.1 tests/lightroom-originals-test.lua   (from the repository root)
local DIR = 'lightroom-plugin/TwellerBookings.lrplugin/'
package.path = DIR .. '?.lua;' .. package.path
local fails = 0
local function ok( c, m ) print( ( c and 'PASS ' or 'FAIL ' ) .. m ); if not c then fails = fails + 1 end end

local function photo( uuid, name, day, fmt, virtual )
    local raw = { uuid = uuid, dateTimeOriginal = day, fileFormat = fmt or 'RAW', isVirtualCopy = virtual }
    return { name = name, getRawMetadata = function( _, k ) return raw[k] end, getFormattedMetadata = function() return name end }
end
local D = 86400
local photos = {
    photo( 'A', 'DSC_1.NEF', 20 * D ), photo( 'B', 'DSC_2.NEF', 20 * D ), photo( 'B2', 'DSC_2.JPG', 20 * D, 'JPG' ),
    photo( 'OLD', 'DSC_3.NEF', 5 * D ), photo( 'C', 'DSC_44.NEF', 20 * D ), photo( 'D', 'DSC_4.NEF', 21 * D ),
}
local sets, message, active, reply, gate = {}, nil, nil, nil, false
local function node( key )
    sets[key] = sets[key] or { key = key, photos = {},
        removeAllPhotos = function( s ) assert( gate ); s.photos = {} end,
        addPhotos = function( s, l ) assert( gate ); for _, p in ipairs( l ) do s.photos[p.name] = true end end }
    return sets[key]
end
local catalog = {
    findPhotoByUuid = function( _, u ) for _, p in ipairs( photos ) do if p:getRawMetadata( 'uuid' ) == u then return p end end end,
    findPhotos = function( _, a )
        local out = {}
        for _, p in ipairs( photos ) do if p.name:lower():find( a.searchDesc.value, 1, true ) then out[#out + 1] = p end end
        return out
    end,
    withWriteAccessDo = function( _, _, f ) gate = true; f(); gate = false end,
    createCollectionSet = function( _, n, parent, prior ) assert( gate and prior ); return node( ( parent and parent.key .. '/' or '' ) .. n ) end,
    createCollection = function( _, n, parent, prior ) assert( gate and prior ); return node( parent.key .. '/' .. n ) end,
    setActiveSources = function( _, s ) active = s end,
}
local prefs, sent = { siteUrl = 'https://x.test/', apiKey = 'k' }, nil
local sdk = {
    LrApplication = { activeCatalog = function() return catalog end },
    LrDate = { timeToUserFormat = function( t ) return string.format( '2026-12-%02d', t / D ) end },
    LrDialogs = { message = function( _, m ) message = m end },
    LrHttp = { get = function( u, h ) sent = { u, h }; return reply[1], { status = reply[2] } end },
    LrLogger = function() return { enable = function() end, trace = function() end } end,
    LrPrefs = { prefsForPlugin = function() return prefs end },
    LrTasks = { pcall = pcall, startAsyncTask = function( f ) f() end },
    LrView = {},
}
function import( n ) return assert( sdk[n], n ) end
local function run( body, status ) reply = { body, status or 200 }; message, active = nil, nil; dofile( DIR .. 'GetOriginals.lua' ) end
local function has( k, n ) return sets[k] and sets[k].photos[n] or false end

local function item( n, u, d ) return string.format( '{"id":1,"name":"%s","source_id":"%s","delivered":%s}', n, u, tostring( d ) ) end
local function body( d1 )
    return '{"ok":true,"sessions":[{"code":"X","client_name":"Zo\\u00eb \\/ Sam","session_date":"2026-12-20","full_set":false,"waiting":4,"photos":['
        .. table.concat( { item( 'DSC_1.NEF', 'A', d1 ), item( 'dsc_2.jpg', '', false ), item( 'DSC_3.jpg', '', false ), item( 'DSC_4.jpg', 'gone', false ), item( 'DSC_9.jpg', '', false ) }, ',' ) .. ']}]}'
end
run( body( false ) )
local K = 'Tweller Originals/Zo\195\171 / Sam, 2026-12-20/'
local T, E = K .. 'To edit and deliver', K .. 'Everything bought'
ok( sent[1] == 'https://x.test/wp-json/tweller-flow-2/v1/originals-purchases', 'asks the right address' )
ok( has( T, 'DSC_1.NEF' ), 'found by Lightroom id' )
ok( has( T, 'DSC_2.NEF' ) and not has( T, 'DSC_2.JPG' ), 'phone upload found by filename, raw file preferred' )
ok( not has( T, 'DSC_3.NEF' ) and message:find( 'DSC_3.jpg is in this catalog, but not from the shoot date', 1, true ), 'same filename from another shoot is refused and reported' )
ok( has( T, 'DSC_4.NEF' ) and not has( T, 'DSC_44.NEF' ), 'camera clock a day out is fine; DSC_44 is not DSC_4' )
ok( message:find( 'DSC_9.jpg is not in this catalog', 1, true ), 'missing photo is reported' )
ok( active and active[1].key == T, 'opens the photos to edit' )
run( body( true ) )
ok( not has( T, 'DSC_1.NEF' ) and has( E, 'DSC_1.NEF' ), 'delivered photo leaves the to-do, stays in everything bought' )
run( '{"ok":true,"sessions":[]}' ); ok( message:find( 'No paid originals' ), 'nothing waiting' )
run( '<html>', 500 ); ok( message:find( 'Could not read' ), 'website error is explained' )
run( '{}', 403 ); ok( message:find( 'API key' ) and prefs.apiKey == '', 'wrong key is asked for again' )
print( fails == 0 and 'ALL PASS' or fails .. ' FAILED' ); os.exit( fails == 0 and 0 or 1 )
