-- Mark Client Picks against a stand-in for the Lightroom SDK.
--   lua5.1 tests/lightroom-mark-test.lua   (from the repository root)
local DIR = 'lightroom-plugin/TwellerBookings.lrplugin/'
package.path = DIR .. '?.lua;' .. package.path
local fails = 0
local function ok( c, m ) print( ( c and 'PASS ' or 'FAIL ' ) .. m ); if not c then fails = fails + 1 end end
_PLUGIN = { id = 'p' }
local prefs, said, reply = { apiKey = 'k', siteUrl = 'https://x.test' }, '', ''
local catalogPhotos, shown, byId, searches = {}, {}, 0, {}
local cols, writing, born, busy = {}, false, {}, nil
local function mustWrite() if not writing then error( 'needs write access' ) end end
local function photo( name, taken, preserved )
    byId = byId + 1
    local p = { localIdentifier = byId, raw = {}, prop = {}, sets = 0 }
    function p:getRawMetadata( k ) if k == 'dateTimeOriginalISO8601' then return taken end return self.raw[ k ] end
    function p:getFormattedMetadata( k ) if k == 'fileName' then return name elseif k == 'preservedFileName' then return preserved end end
    function p:setRawMetadata( k, v ) mustWrite(); self.raw[ k ] = v; self.sets = self.sets + 1 end
    function p:setPropertyForPlugin( _, k, v ) mustWrite(); self.prop[ k ] = v end
    function p:getPropertyForPlugin( _, k ) return self.prop[ k ] end
    function p:addKeyword( w ) self.kw = w end
    return p
end
local function collection( name, parent )
    local id = ( parent and parent.id .. '/' or '' ) .. name
    mustWrite(); if not cols[ id ] then born[ id ] = true end
    cols[ id ] = cols[ id ] or { id = id, list = {}, getPhotos = function( c ) if born[ id ] and writing then error( 'not saved yet' ) end return c.list end,
        addPhotos = function( c, l ) for _, x in ipairs( l ) do c.list[ #c.list + 1 ] = x end end, removePhotos = function( c ) c.list = {} end }
    return cols[ id ]
end
local catalog = {
    withWriteAccessDo = function( _, _, fn ) writing, born = true, {}; fn(); writing = false; return busy or 'executed' end,
    findPhotos = function( _, q ) searches[ #searches + 1 ] = q.searchDesc; return catalogPhotos end,
    getMultipleSelectedOrAllPhotos = function() return shown end,
    -- The third one is a field version, not a value to look for
    findPhotosWithProperty = function( _, id, k, version )
        if version ~= nil and type( version ) ~= 'number' then error( 'LrCatalog:findPhotosWithProperty: optFieldVersion parameter is not a number' ) end
        local l = {}; for _, p in ipairs( catalogPhotos ) do if p.prop[ k ] then l[ #l + 1 ] = p end end return l
    end,
    createCollectionSet = function( _, n, p ) return collection( n, p ) end,
    createCollection = function( _, n, p ) return collection( n, p ) end,
    createKeyword = function( _, n ) mustWrite(); if born[ n ] then return nil end born[ n ] = true; return n end,   -- nil for one made in this same step
    setActiveSources = function( _, s ) shown.source = s[1] end,
}
local lib = {
    LrLogger = function() return { enable = function() end, trace = function() end, info = function() end } end,
    LrPrefs = { prefsForPlugin = function() return prefs end },
    LrPathUtils = { child = function( a, b ) return a .. '/' .. b end, leafName = function( p ) return p:match( '[^/]+$' ) or '' end, extension = function( p ) return p:match( '%.([^.]*)$' ) end, getStandardFilePath = function() return '/nowhere' end },
    LrFileUtils = { exists = function() return false end },
    LrTasks = { pcall = pcall, startAsyncTask = function( fn ) fn() end },
    LrDialogs = { message = function( t, m, s ) said = t .. ' | ' .. tostring( m ) .. ' | ' .. tostring( s ) end },
    LrProgressScope = function() return { setCaption = function() end, setPortionComplete = function() end, done = function() end } end,
    LrApplication = { activeCatalog = function() return catalog end },
    LrHttp = { get = function() return reply, { status = 200 } end },
}
function import( n ) return lib[n] or setmetatable( {}, { __index = function() return function() end end } ) end

local function session( picks )
    return '{"ok":true,"sessions":[{"code":"24-Dec-Mia","client_name":"Mia","date":"2026-12-24","picks":[' .. picks .. ']},'
        .. '{"code":"23-Dec-Kia","client_name":"Kia","date":"2026-12-23","picks":[{"frame":"DSC00050","order":1,"extra":false,"taken":""}]}]}'
end
local P1 = '{"frame":"DSC00001","order":1,"extra":false,"taken":"2026-12-24T10:00:00","backdrop":"winter-lodge"}'
local P2 = '{"frame":"DSC00002","order":2,"extra":true,"taken":"2026-12-24T10:00:05","backdrop":""}'
local raw1, raw2 = photo( 'DSC00001.ARW', '2026-12-24T10:00:00' ), photo( 'DSC00002.ARW', '2026-12-24T10:00:05-04:00' )
local other = photo( 'DSC00001.ARW', '2026-12-24T15:00:00' )           -- second camera, same name, same day
local jpg   = photo( 'DSC00001.JPG', '2026-12-24T10:00:00' )
local old   = photo( 'DSC00002.ARW', '2025-01-01T10:00:05' )
catalogPhotos = { jpg, other, raw1, raw2, old }
reply = session( P1 .. ',' .. P2 )

dofile( DIR .. 'MarkPicksMenu.lua' )
ok( raw1.raw.pickStatus == 1 and raw1.raw.rating == 1 and raw1.raw.colorNameForLabel == 'blue' and raw1.prop.clientPick == 'Included #1', 'an included pick is flagged on its RAW' )
ok( raw1.prop.backdrop == 'Winter Lodge' and raw1.prop.sessionCode == '24-Dec-Mia', 'with its backdrop and shoot' )
ok( raw2.raw.rating == 2 and raw2.raw.colorNameForLabel == 'purple' and raw2.prop.clientPick == 'Extra #2', 'an extra gets 2 stars and purple' )
ok( other.sets == 0 and jpg.sets == 0 and old.sets == 0, 'same name from another camera, another year, or the JPG beside it: untouched' )
ok( said:find( 'Mia: all 2 picks marked', 1, true ) and said:find( 'No RAWs in Lightroom yet for: Kia', 1, true ), 'says who is done and who is waiting: ' .. said )
ok( #cols[ 'Tweller Studio/2026-12-24 Mia/Client picks' ].list == 2 and not cols[ 'Tweller Studio/2026-12-23 Kia/Client picks' ], 'a collection for Mia, none for Kia' )
ok( searches[1].criteria == 'captureTime' and searches[1].value < searches[1].value2, 'looks up photos by the day' )

raw1.raw.colorNameForLabel, raw1.raw.rating = 'green', 5
dofile( DIR .. 'MarkPicksMenu.lua' )
ok( raw1.raw.colorNameForLabel == 'green' and raw1.raw.rating == 5 and said:find( 'already marked', 1, true ), 'run again: your own stars and colours stay' )

local kia = photo( 'Kia-001.ARW', '2026-12-23T09:00:00', 'DSC00050.ARW' )
shown = { kia }                                                          -- only on screen, and renamed on import
reply = session( P1 )
dofile( DIR .. 'MarkPicksMenu.lua' )
ok( kia.prop.clientPick == 'Included #1', 'matched by day when there is no time, and by the name before it was renamed' )
ok( raw2.prop.clientPick == '' and raw2.raw.pickStatus == 0 and raw1.raw.rating == 5, 'a pick the client dropped is unmarked' )

ok( raw1.prop.clientPick == 'Included #1', 'marking one client leaves the picks of another alone' )
prefs.keywordBackdrops, raw1.prop, raw2.prop = true, {}, {}
reply = session( P1 .. ',' .. P2:gsub( '"backdrop":""', '"backdrop":"winter-lodge"' ) )
dofile( DIR .. 'MarkPicksMenu.lua' )
ok( raw1.kw == 'Winter Lodge' and raw2.kw == 'Winter Lodge', 'two photos with the same backdrop both get its keyword' )
busy, raw1.prop = 'aborted', {}
dofile( DIR .. 'MarkPicksMenu.lua' )
ok( said:find( 'Lightroom was busy', 1, true ), 'says so when Lightroom was too busy to mark anything' )
busy, prefs.keywordBackdrops, reply = nil, false, session( P1 )

catalog.findPhotos = function() error( 'no such search' ) end
raw1.prop, raw1.raw, shown = {}, {}, { raw1 }
dofile( DIR .. 'MarkPicksMenu.lua' )
ok( raw1.raw.rating == 1, 'still works from what is on screen if the search is refused' )
reply = '{"ok":true,"sessions":[]}'
dofile( DIR .. 'MarkPicksMenu.lua' )
ok( said:find( 'No client has sent', 1, true ), 'nobody has chosen yet' )
prefs.apiKey = ''
dofile( DIR .. 'MarkPicksMenu.lua' )
ok( said:find( 'Plug-in Manager', 1, true ), 'no API key: says where to set it' )
print( fails == 0 and 'ALL PASS' or fails .. ' FAILED' ); os.exit( fails )
