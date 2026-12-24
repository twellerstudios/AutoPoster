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
function Picks.apply( s, data, useSelection, who )
    local catalog = LrApplication.activeCatalog()
    local frames, pickBy = {}, {}
    for _, p in ipairs( data.picks or {} ) do
        frames[ #frames + 1 ] = p.frame
        pickBy[ p.frame ] = p
    end
    local photos = Common.candidatePhotos( catalog, s, useSelection )
    local matched = Common.indexByFrame( photos, frames )
    local previously = catalog:findPhotosWithProperty( _PLUGIN.id, 'sessionCode', s.code ) or {}
    local keywordOn = Common.prefs().keywordBackdrops

    local cols, nMatched, nExtra, cleared = nil, 0, 0, 0
    local ok, werr = LrTasks.pcall( function()
        catalog:withWriteAccessDo( 'Tweller Studio: client picks for ' .. who, function()
            cols = Common.ensureCollections( catalog, s.raw_dir and s or { date = s.date or '', client = who } )
            local parentKw = keywordOn and catalog:createKeyword( 'Tweller backdrop', {}, false, nil, true ) or nil
            local picked, pickedIds = {}, {}
            for frame, photo in pairs( matched ) do
                local p = pickBy[ frame ]
                local extra = p.extra == true
                photo:setRawMetadata( 'pickStatus', 1 )
                photo:setRawMetadata( 'rating', extra and 2 or 1 )
                photo:setRawMetadata( 'colorNameForLabel', extra and 'purple' or 'blue' )
                photo:setPropertyForPlugin( _PLUGIN, 'sessionCode', s.code )
                photo:setPropertyForPlugin( _PLUGIN, 'frame', frame )
                photo:setPropertyForPlugin( _PLUGIN, 'clientPick', ( extra and 'Extra #' or 'Included #' ) .. tostring( p.order ) )
                if p.backdrop and p.backdrop ~= '' and p.backdrop ~= 'as-shot' then
                    local name = titleCase( p.backdrop )
                    photo:setPropertyForPlugin( _PLUGIN, 'backdrop', name )
                    if parentKw then photo:addKeyword( catalog:createKeyword( name, {}, false, parentKw, true ) ) end
                elseif p.backdrop == 'as-shot' then
                    photo:setPropertyForPlugin( _PLUGIN, 'backdrop', 'Keep as shot' )
                end
                picked[ #picked + 1 ] = photo
                pickedIds[ photo.localIdentifier ] = true
                nMatched = nMatched + 1
                if extra then nExtra = nExtra + 1 end
            end
            for _, ph in ipairs( previously ) do
                local mark = ph:getPropertyForPlugin( _PLUGIN, 'clientPick' )
                if not pickedIds[ ph.localIdentifier ] and mark and mark ~= '' then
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
    return { ok = ok, err = werr, matched = nMatched, extra = nExtra, cleared = cleared, missing = missing, frames = frames, cols = cols }
end

return Picks
