-- Runs the export in TwellerBookingsExport.lua against a stand-in for the Lightroom SDK.
--   lua5.1 tests/lightroom-export-test.lua   (from the repository root)
local DIR = 'lightroom-plugin/TwellerBookings.lrplugin/'
package.path = DIR .. '?.lua;' .. package.path
local fails = 0
local function ok( c, m ) print( ( c and 'PASS ' or 'FAIL ' ) .. m ); if not c then fails = fails + 1 end end
local tmp = os.tmpname()
local posts, sent, message, stored, active, copies, onDisk, gets, reply, asked, prefs = {}, {}, nil, {}, nil, {}, {}, {}, nil, {}, {}
local photoDate, tasks, held = nil, {}, false
local lib = {
    LrLogger = function() return { enable = function() end, trace = function() end } end,
    LrHttp = {
        post = function( url, body )
            posts[#posts + 1] = url
            sent[#sent + 1] = body
            local named = body:find( 'name="name_by_code"', 1, true ) and reply and ',"filename":"' .. reply .. '-' .. string.format( '%03d', 40 + #posts ) .. '.jpg"' or ''
            return '{"ok":true,"proof_id":' .. #posts .. named .. ( stored[#posts] and ',"stored":"' .. stored[#posts] .. '"' or '' ) .. '}', { status = 200 }
        end,
        get = function( url )
            gets[#gets + 1] = url
            if url:find( '/automation/sessions', 1, true ) then return asked.fn( url ) end
            if url:find( '/automation/storage', 1, true ) then return active == nil and '{"code":"rest_no_route"}' or '{"ok":true,"active":' .. tostring( active ) .. '}', { status = 200 } end
            return '{"ok":true}', { status = 200 }
        end,
    },
    LrPathUtils = { getStandardFilePath = function() return '/nowhere' end, extension = function( p ) return p:match( '%.([^.]*)$' ) end, leafName = function( p ) return ( p:match( '[^/]+$' ) ) end, child = function( a, b ) return a .. '/' .. b end },
    LrFileUtils = {
        delete = function() end, createAllDirectories = function() end,
        copy = function( _, to ) copies[#copies + 1] = to; onDisk[to] = true end,
        exists = function( p ) return onDisk[p] and 'file' or false end,
        chooseUniqueFileName = function( p ) return onDisk[p] and p:gsub( '%.jpg$', '-2.jpg' ) or p end,
    },
    LrDialogs = { message = function( _, m ) message = m end },
    -- Tasks run at once, or wait in `tasks` while `held` is on
    LrTasks = { pcall = pcall, sleep = function() end, startAsyncTask = function( fn ) if held then tasks[#tasks + 1] = fn else fn() end end },
    LrPrefs = { prefsForPlugin = function() return prefs end },
    LrApplication = { activeCatalog = function() return { getTargetPhoto = function()
        return photoDate and { getRawMetadata = function( _, k ) return k == 'dateTimeOriginalISO8601' and photoDate .. 'T19:30:00' or nil end }
    end } end },
    LrColor = function() return {} end,
}
function import( n ) return lib[n] or setmetatable( {}, { __index = function() return function() end end } ) end
local provider = dofile( DIR .. 'TwellerBookingsExport.lua' )
local function export( target, where, on, more )
    posts, sent, copies, message, stored, active = {}, {}, {}, nil, where, on
    local fh = io.open( tmp, 'wb' ); fh:write( 'jpeg' ); fh:close()
    local photo = { getFormattedMetadata = function() return 'DSC_1.NEF' end, getRawMetadata = function() return 'uuid' end }
    local list = {}
    for i = 1, #where do list[i] = { photo = photo, waitForRender = function() return true, tmp end, uploadFailed = function() end } end
    local props = { siteUrl = 'https://example.com', apiKey = 'k', sessionCode = 'TW-1', uploadTarget = target }
    for k, v in pairs( more or {} ) do props[k] = v end
    provider.processRenderedPhotos( {}, {
        exportSession = { countRenditions = function() return #where end },
        propertyTable = props,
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

-- ── File names and quality ──
local function has( body, name, value ) return body:find( 'name="' .. name .. '"\r\n\r\n' .. value .. '\r\n', 1, true ) ~= nil end
local rendered = tmp:match( '[^/]+$' )
reply = 'TW-1'
export( 'gallery', { 'bucket', 'bucket' }, true, { localExportDir = '/out' } )
ok( sent[1]:find( 'filename="TW-1-001.jpg"', 1, true ) and sent[2]:find( 'filename="TW-1-002.jpg"', 1, true ), 'album photos are named after the shoot code' )
ok( has( sent[1], 'name_by_code', '1' ) and has( sent[1], 'source_name', 'DSC_1.NEF' ), 'the website numbers them and is told the original name' )
ok( copies[1] == '/out/TW-1/TW-1-041.jpg' and copies[2] == '/out/TW-1/TW-1-042.jpg', 'the local copy has the same name as in the album' )
export( 'originals', { 'bucket' }, true )
ok( sent[1]:find( 'filename="TW-1-Original-001.jpg"', 1, true ) and has( sent[1], 'source_name', 'DSC_1.NEF' ) and has( sent[1], 'category', 'originals' ), 'bought originals are named after the shoot too' )
for _, t in ipairs { 'culling', 'previews' } do
    export( t, { 'bucket' }, true, { localExportDir = '/out' } )
    ok( sent[1]:find( 'filename="' .. rendered .. '"', 1, true ) and has( sent[1], 'original_filename', 'DSC_1.NEF' ) and not sent[1]:find( 'name_by_code', 1, true ) and copies[1] == '/out/TW-1/' .. rendered, t .. ' keeps the camera names' )
end
onDisk = { ['/out/TW-1/TW-1-001.jpg'] = true }
export( 'none', { false, false }, nil, { localExportDir = '/out' } )
ok( #posts == 0 and copies[1] == '/out/TW-1/TW-1-002.jpg' and copies[2] == '/out/TW-1/TW-1-003.jpg', 'photos only for this computer are named too, and replace nothing' )
export( 'none', { false }, nil, { localExportDir = '/out', sessionCode = '' } )
ok( copies[1]:match( '[^/]+$' ) == rendered, 'with no shoot chosen they keep their names' )
for t, q in pairs { gallery = 1, originals = 1, none = 1, culling = 0.6, previews = 0.75 } do
    local set = { uploadTarget = t, LR_jpeg_quality = 0.8, LR_jpeg_useLimitSize = true, LR_renamingTokensOn = true }
    provider.updateExportSettings( set )
    ok( set.LR_jpeg_quality == q and set.LR_renamingTokensOn == false and ( q < 1 or set.LR_jpeg_useLimitSize == false ), t .. ' quality is ' .. q * 100 )
end

-- ── Finding the shoot ──
local function props( start )
    local values, watch = {}, {}
    for _, field in ipairs( provider.exportPresetFields ) do values[field.key] = field.default end
    values.apiKey = 'k'
    for k, v in pairs( start or {} ) do values[k] = v end
    local p
    p = setmetatable( {}, {
        __index = function( _, k )
            if k == 'addObserver' then return function( _, key, fn ) watch[key] = watch[key] or {}; table.insert( watch[key], fn ) end end
            return values[k]
        end,
        __newindex = function( _, k, v )
            if values[k] == v then return end
            values[k] = v
            for _, fn in ipairs( watch[k] or {} ) do fn( p, k, v ) end
        end,
    } )
    return p
end
local function row( name, day, code, more ) return string.format( '{"tracking_code":"%s","client_name":"%s","client_email":"%s@example.test","session_date":%s,"current_stage":"%s","notes":"say \\"hi\\" {","shoot":{"type":"Portrait","package":"Mini \\u0026 More","backdrop":null}}', code, name, code:lower(), day and '"' .. day .. '"' or 'null', more or 'editing' ) end
local site = {
    row( 'Jos\\u00e9 Baptiste', '2026-12-30', 'D' ), row( 'Janelle O\'Neil', '2026-12-20', 'A' ), row( 'Jane Doe', '2026-12-01', 'B' ),
    row( 'Marcus \\/ Jane', '2026-06-01', 'C' ), row( 'Gone', '2026-12-19', 'X', 'cancelled' ), row( 'Later', nil, 'E' ),
}
asked.fn = function() return '[' .. table.concat( site, ',' ) .. ']', { status = 200 } end
local function codes( p ) local t = {}; for _, i in ipairs( p.shootItems ) do t[#t + 1] = i.value end; return table.concat( t, ' ' ) end

photoDate = '2026-12-02'
local p = props()
provider.startDialog( p )
ok( codes( p ) == 'B A D C E', 'the shoots are there when the dialog opens, the photos\' own date first: ' .. codes( p ) )
ok( p.shootItems[1].title == 'Jane Doe  ·  1 Dec 2026  ·  Portrait  ·  Mini & More', p.shootItems[1].title )
ok( p.shootItems[3].title:find( 'José', 1, true ) == 1 and p.shootItems[4].title:find( 'Marcus / Jane', 1, true ) == 1, 'accents and slashes read properly' )
p.searchText = 'j'; p.searchText = 'jan'
ok( codes( p ) == 'B A C', 'the list follows the typing' )
p.searchText = 'JANE d'
ok( codes( p ) == 'B', 'capitals and a second word work' )
p.searchText = 'doe jane'
ok( codes( p ) == 'B', 'so does surname first' )
p.searchText = '20 dec'
ok( codes( p ) == 'A', 'so does a date' )
p.searchText = 'zzz'
ok( codes( p ) == '' and p.shootItems[1].title == 'No shoot matches "zzz".', 'no match is said' )
p.pickedShoot = { '' }
ok( p.sessionCode == '', 'clicking that line picks nothing' )
p.searchText = 'doe'; p.pickedShoot = { 'B' }
ok( p.sessionCode == 'B' and p.chosenText:find( 'Jane Doe', 1, true ) == 1 and not p.chosenText:find( 'Check', 1, true ), 'one click fills in the shoot code' )
ok( p.filesText:find( 'B-001.jpg, B-002.jpg', 1, true ) == 1 and p.LR_jpeg_quality == 1, 'and the file names' )
p.uploadTarget = 'originals'
ok( p.filesText:find( 'B-Original-001.jpg', 1, true ) == 1, 'originals show theirs' )
p.uploadTarget = 'culling'
ok( p.filesText:find( 'Camera names are kept', 1, true ) == 1, 'proofs say they keep the camera names' )
p.searchText = ''
ok( p.sessionCode == 'B', 'clearing the search keeps the choice' )
p.pickedShoot = { 'C' }
ok( p.chosenText:find( 'taken on 2 Dec 2026', 1, true ), 'a shoot from another date is pointed out' )
p.sessionCode = 'NOPE'
ok( p.chosenText:find( 'not in the list', 1, true ), 'an unknown code is pointed out' )

asked.fn = function() return '{"message":"no"}', { status = 401 } end
p = props(); provider.startDialog( p )
ok( p.shootItems[1].title:find( 'did not accept the API key', 1, true ), 'a refused key is explained in the list' )
asked.fn = function() return nil, { error = { errorCode = 'timedOut' } } end
p = props(); provider.startDialog( p )
ok( p.shootItems[1].title:find( 'timedOut', 1, true ) and p.shootItems[1].title:find( 'Refresh', 1, true ), 'so is a website that does not answer' )
gets, prefs = {}, {}
p = props { apiKey = '' }; provider.startDialog( p )
ok( #gets == 0 and p.shootItems[1].title:find( 'API key', 1, true ), 'without a key it asks for one' )
asked.fn = function() return '[' .. table.concat( site, ',' ) .. ']', { status = 200 } end
p.apiKey = 'k'
ok( codes( p ):find( 'A', 1, true ), 'and loads as soon as it is filled in' )
prefs = { apiKey = 'saved' }
p = props { apiKey = '' }; provider.startDialog( p )
ok( p.apiKey == 'saved', 'a key used before is remembered' )
prefs = {}

-- More shoots than the website sends at once: older ones are looked up there
local many = {}
for n = 1, 300 do many[n] = row( 'Client ' .. n, '2026-11-01', 'M' .. n ) end
asked.fn = function( url )
    if url:find( 'search=', 1, true ) then return '[' .. row( 'Old Friend', '2019-01-01', 'OLD' ) .. ']', { status = 200 } end
    return '[' .. table.concat( many, ',' ) .. ']', { status = 200 }
end
p = props(); provider.startDialog( p )
gets, held = {}, true
p.searchText = 'fr'; p.searchText = 'fri'; p.searchText = 'friend'
ok( p.shootItems[1].title == 'Searching...', 'an older name says it is searching' )
held = false
for _, fn in ipairs( tasks ) do fn() end
ok( #gets == 1 and gets[1]:find( 'search=friend', 1, true ) and codes( p ) == 'OLD', 'and is found with one request, for the last thing typed' )

asked.fn = function() return '[' .. table.concat( site, ',' ) .. ']', { status = 200 } end
tasks, held = {}, true
p = props(); provider.startDialog( p ); p.searchText = 'doe'
ok( p.shootItems[1].title == 'Loading your shoots...', 'typing before the shoots are in does not say there are none' )
held = false
for _, fn in ipairs( tasks ) do fn() end
ok( codes( p ) == 'B', 'and the search counts once they are' )

-- The dialog itself builds, with the search above the list
local built = {}
local f = setmetatable( {}, { __index = function( _, kind ) return function( _, t ) t.kind = kind; built[#built + 1] = t; return t end end } )
lib.LrView = nil
provider.sectionsForTopOfDialog( f, p )
local search, list
for n, t in ipairs( built ) do
    if t.kind == 'edit_field' and t.immediate then search = n end
    if t.kind == 'simple_list' then list = n end
end
ok( search and list and search < list, 'the search box sits right above the list' )

os.remove( tmp )
print( fails == 0 and 'ALL PASS' or fails .. ' FAILED' )
os.exit( fails == 0 and 0 or 1 )
