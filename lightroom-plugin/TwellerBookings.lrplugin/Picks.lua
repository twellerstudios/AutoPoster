--[[
    Marks a client's picks on their photos (shared by "Sync client picks" and the
    After-the-shoot pipeline). No dialogs here.
      Pick flag · ★1 + Blue = included · ★2 + Purple = extra
      "Client pick", "Backdrop", backdrop keyword · collection "Client picks"
]]
local LrApplication = import 'LrApplication'
local LrTasks       = import 'LrTasks'

local Common = require 'Common'

local Picks = {}

local function titleCase( key )
    return ( tostring( key ):gsub( '[-_]', ' ' ):gsub( '(%a)([%w]*)', function( a, b ) return a:upper() .. b end ) )
end

--- Returns { ok, err, matched = n, extra = n, cleared = n, missing = { frames }, frames = { frames }, cols }
--- `found` = { { pick, photo }, ... } when the photos are already known. Photos that
--- carry this very mark are then left alone, so stars and colours changed since stay.
function Picks.apply( s, data, useSelection, who, found )
    local catalog = LrApplication.activeCatalog()
    local frames, pickBy = {}, {}
    for _, p in ipairs( data.picks or {} ) do
        frames[ #frames + 1 ] = p.frame
        pickBy[ p.frame ] = p
    end
    local matched, known = {}, found ~= nil
    if not found then
        local photos = Common.candidatePhotos( catalog, s, useSelection )
        matched = Common.indexByFrame( photos, frames )
        found = {}
        for frame, photo in pairs( matched ) do found[ #found + 1 ] = { pick = pickBy[ frame ], photo = photo, mark = true } end
    end
    local previously = catalog:findPhotosWithProperty( _PLUGIN.id, 'sessionCode', s.code ) or {}
    local keywordOn = Common.prefs().keywordBackdrops

    local cols, nMatched, nExtra, nNew, cleared = nil, 0, 0, 0, 0
    local ok, werr = LrTasks.pcall( function()
        catalog:withWriteAccessDo( 'Tweller Studio: client picks for ' .. who, function()
            cols = Common.ensureCollections( catalog, s.raw_dir and s or { date = s.date or '', client = who } )
            local parentKw = keywordOn and catalog:createKeyword( 'Tweller backdrop', {}, false, nil, true ) or nil
            local picked, pickedIds, here = {}, {}, {}
            for _, hit in ipairs( found ) do
                local p, photo = hit.pick, hit.photo
                local extra = p.extra == true
                local label = ( extra and 'Extra #' or 'Included #' ) .. tostring( p.order )
                local had = photo:getPropertyForPlugin( _PLUGIN, 'clientPick' )
                local same = had and had ~= '' and ( had:sub( 1, 5 ) == 'Extra' ) == extra
                if hit.mark or not same then
                    photo:setRawMetadata( 'pickStatus', 1 )
                    photo:setRawMetadata( 'rating', extra and 2 or 1 )
                    photo:setRawMetadata( 'colorNameForLabel', extra and 'purple' or 'blue' )
                    nNew = nNew + 1
                end
                photo:setPropertyForPlugin( _PLUGIN, 'sessionCode', s.code )
                photo:setPropertyForPlugin( _PLUGIN, 'frame', p.frame )
                photo:setPropertyForPlugin( _PLUGIN, 'clientPick', label )
                if p.backdrop and p.backdrop ~= '' and p.backdrop ~= 'as-shot' then
                    local name = titleCase( p.backdrop )
                    photo:setPropertyForPlugin( _PLUGIN, 'backdrop', name )
                    if parentKw then photo:addKeyword( catalog:createKeyword( name, {}, false, parentKw, true ) ) end
                elseif p.backdrop == 'as-shot' then
                    photo:setPropertyForPlugin( _PLUGIN, 'backdrop', 'Keep as shot' )
                end
                here[ p.frame ] = true
                picked[ #picked + 1 ] = photo
                pickedIds[ photo.localIdentifier ] = true
                nMatched = nMatched + 1
                if extra then nExtra = nExtra + 1 end
            end
            for _, ph in ipairs( previously ) do
                local mark = ph:getPropertyForPlugin( _PLUGIN, 'clientPick' )
                local frame = ph:getPropertyForPlugin( _PLUGIN, 'frame' )
                if known and mark and mark ~= '' and frame and pickBy[ frame ] and not here[ frame ] then
                    picked[ #picked + 1 ] = ph   -- marked earlier and still chosen: it stays
                elseif not pickedIds[ ph.localIdentifier ] and mark and mark ~= '' then
                    ph:setPropertyForPlugin( _PLUGIN, 'clientPick', '' )
                    ph:setRawMetadata( 'pickStatus', 0 )
                    ph:setRawMetadata( 'colorNameForLabel', 'none' )
                    cleared = cleared + 1
                end
            end
            local old = cols.picks:getPhotos()
            if #old > 0 then cols.picks:removePhotos( old ) end
            if #picked > 0 then cols.picks:addPhotos( picked ) end
        end, { timeout = 60 } )
    end )
    local missing = {}
    for _, frame in ipairs( frames ) do
        if not matched[ frame ] then missing[ #missing + 1 ] = frame end
    end
    return { ok = ok, err = werr, matched = nMatched, extra = nExtra, new = nNew, cleared = cleared, missing = missing, frames = frames, cols = cols }
end

return Picks
