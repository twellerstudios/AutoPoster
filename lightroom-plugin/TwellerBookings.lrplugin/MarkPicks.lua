--[[
    Library > Plug-in Extras > Mark Client Picks

    For RAWs imported from the memory card. Asks the website which clients have sent
    their choices, finds those photos in Lightroom and marks them. No shoot code to
    look up and nothing to select: a photo is known by its camera name and the moment
    it was taken. Photos sent some other way than "Upload from Card" have no such time
    on the website; for them the name has to match on the day of the shoot.
]]
local LrApplication = import 'LrApplication'
local LrDialogs     = import 'LrDialogs'
local LrProgressScope = import 'LrProgressScope'
local LrTasks       = import 'LrTasks'

local Common = require 'Common'
local Picks  = require 'Picks'

local TITLE = 'Mark Client Picks'
local Mark  = {}

local function meta( photo, how, key )
    local ok, v = LrTasks.pcall( function() return photo[ how ]( photo, key ) end )
    return ok and v or nil
end

--- "2026-12-24" and a number of days: the day before is -1.
local function dayFrom( date, days )
    local y, m, d = tostring( date or '' ):match( '^(%d%d%d%d)%-(%d%d)%-(%d%d)' )
    if not y or y == '0000' then return nil end
    return os.date( '%Y-%m-%d', os.time { year = tonumber( y ), month = tonumber( m ), day = tonumber( d ) + days, hour = 12 } )
end

--- The days a shoot's photos were taken on, as { ['2026-12-24'] = true }.
local function daysOf( s )
    local days = {}
    for _, p in ipairs( s.picks or {} ) do
        local taken = tostring( p.taken or '' )
        if taken ~= '' then days[ taken:sub( 1, 10 ) ] = true
        elseif dayFrom( s.date, 0 ) then days[ dayFrom( s.date, 0 ) ] = true end
    end
    return days
end

--- Photos in the catalog from those days, and whatever is on screen in the Library.
local function photosOf( catalog, days )
    local seen, list = {}, {}
    local function add( photos )
        for _, ph in ipairs( photos or {} ) do
            if not seen[ ph.localIdentifier ] then
                seen[ ph.localIdentifier ] = true
                local taken = tostring( meta( ph, 'getRawMetadata', 'dateTimeOriginalISO8601' ) or '' ):sub( 1, 19 )
                if days[ taken:sub( 1, 10 ) ] then
                    local name = meta( ph, 'getFormattedMetadata', 'fileName' ) or ''
                    local was  = meta( ph, 'getFormattedMetadata', 'preservedFileName' )   -- renamed on import
                    list[ #list + 1 ] = {
                        photo = ph, taken = taken, raw = Common.isRawPath( name ),
                        stems = { Common.stem( name ), was and was ~= '' and Common.stem( was ) or nil },
                    }
                end
            end
        end
    end
    for day in pairs( days ) do
        local ok, found = LrTasks.pcall( function()
            return catalog:findPhotos { searchDesc = { criteria = 'captureTime', operation = 'in', value = dayFrom( day, -1 ), value2 = dayFrom( day, 1 ) } }
        end )
        if ok then add( found ) else Common.log( 'findPhotos ' .. day .. ': ' .. tostring( found ) ) end
    end
    local ok, shown = LrTasks.pcall( function() return catalog:getMultipleSelectedOrAllPhotos() end )
    if ok then add( shown ) end
    return list
end

--- The best photo for one pick: the RAW before a JPG, the plain name before "-edit".
local function match( s, pick, photos )
    local taken = tostring( pick.taken or '' )
    local day   = taken == '' and dayFrom( s.date, 0 ) or nil
    local best, score
    for _, ph in ipairs( photos ) do
        if ( taken ~= '' and ph.taken == taken ) or ( day and ph.taken:sub( 1, 10 ) == day ) then
            for _, stem in ipairs( ph.stems ) do
                if Common.matchesFrame( stem, pick.frame ) then
                    local n = ( ph.raw and 2 or 0 ) + ( stem == tostring( pick.frame ):upper() and 1 or 0 )
                    if not score or n > score then best, score = ph.photo, n end
                end
            end
        end
    end
    return best
end

--- Marks everything it can. Returns a list of { who, picks, matched, new, extra, cleared, err }, or nil and why.
function Mark.run( progress )
    local data, err = Common.get( '/studio/picks', { days = 90 } )
    if not data then return nil, err end
    local catalog = LrApplication.activeCatalog()
    local days = {}
    for _, s in ipairs( data.sessions or {} ) do
        for day in pairs( daysOf( s ) ) do days[ day ] = true end
    end
    progress:setCaption( 'Looking for the photos in Lightroom' )
    local photos = photosOf( catalog, days )
    local out = {}
    for i, s in ipairs( data.sessions or {} ) do
        progress:setCaption( tostring( s.client_name ) )
        progress:setPortionComplete( i - 1, #data.sessions )
        local found = {}
        for _, p in ipairs( s.picks ) do
            local photo = match( s, p, photos )
            if photo then found[ #found + 1 ] = { pick = p, photo = photo } end
        end
        local row = { who = s.client_name, date = s.date, picks = #s.picks, matched = #found, new = 0, extra = 0, cleared = 0 }
        if #found > 0 then
            local r = Picks.apply( { code = s.code, date = s.date or '', client = s.client_name }, s, false, s.client_name, found )
            if r.ok then
                row.new, row.extra, row.cleared, row.cols = r.new, r.extra, r.cleared, r.cols
            else
                row.err = tostring( r.err )
            end
        end
        out[ #out + 1 ] = row
    end
    return out
end

--- What happened, in words. Returns the text, and whether every photo was found.
function Mark.words( rows )
    local lines, waiting, whole = {}, {}, true
    for _, r in ipairs( rows ) do
        if r.err then
            whole = false
            lines[ #lines + 1 ] = r.who .. ': Lightroom was busy, nothing was marked. Try again in a moment.'
        elseif r.matched == 0 then
            waiting[ #waiting + 1 ] = r.who
        else
            local t = r.who .. ': '
            if r.matched < r.picks then
                whole = false
                t = t .. r.matched .. ' of ' .. r.picks .. ' picks marked. The others are not in Lightroom yet.'
            else
                t = t .. 'all ' .. r.picks .. ' picks ' .. ( r.new == 0 and r.cleared == 0 and 'were already marked.' or 'marked.' )
            end
            if r.extra > 0 then t = t .. ' ' .. r.extra .. ' extra (purple).' end
            if r.cleared > 0 then t = t .. ' ' .. r.cleared .. ' no longer chosen, unmarked.' end
            lines[ #lines + 1 ] = t
        end
    end
    if #waiting > 0 then
        local names = {}
        for i = 1, math.min( #waiting, 8 ) do names[ i ] = waiting[ i ] end
        lines[ #lines + 1 ] = ( #lines > 0 and '\n' or '' ) .. 'No RAWs in Lightroom yet for: ' .. table.concat( names, ', ' )
            .. ( #waiting > 8 and ' and ' .. ( #waiting - 8 ) .. ' more' or '' ) .. '.'
    end
    return table.concat( lines, '\n' ), whole, #waiting < #rows
end

--- The menu item.
function Mark.menu()
    if Common.trim( Common.prefs().apiKey ) == '' then
        return Common.alert( TITLE, 'Set the website and API key in Plug-in Manager first.', 'warning' )
    end
    local progress = LrProgressScope { title = TITLE }
    progress:setCaption( 'Asking the website who has chosen' )
    local fine, rows, err = LrTasks.pcall( Mark.run, progress )
    progress:done()
    if not fine then
        Common.log( 'Mark Client Picks: ' .. tostring( rows ) )
        return Common.alert( TITLE, 'Something went wrong: ' .. tostring( rows ), 'critical' )
    end
    if not rows then return Common.alert( TITLE, err, 'critical' ) end
    if #rows == 0 then
        return Common.alert( TITLE, 'No client has sent their choices in the last 90 days. Run this again when one has.' )
    end
    local text, whole, any = Mark.words( rows )
    if not any then
        return Common.alert( TITLE, text .. '\n\nImport them from the card, then run this again.', 'warning' )
    end
    for _, r in ipairs( rows ) do
        if r.cols and r.new > 0 then
            LrTasks.pcall( function() LrApplication.activeCatalog():setActiveSources { r.cols.picks } end )
            break
        end
    end
    Common.alert( TITLE, text .. '\n\nPicks are flagged: 1 star and blue is included, 2 stars and purple is an extra. '
        .. 'Each client has a "' .. Common.PICKS_NAME .. '" collection under ' .. Common.ROOT_SET .. '.', whole and 'info' or 'warning' )
end

return Mark
