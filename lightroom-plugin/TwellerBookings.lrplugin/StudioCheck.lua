--[[
    Library › Plug-in Extras › Tweller Studio: Check delivery

    Compares the client's picks with the finished photos in their online
    gallery, so no chosen photo is forgotten. A gallery file counts for a
    frame when its own name, or its name before it was named after the shoot,
    starts with the frame id (DSC02281.jpg, DSC02281-christmas.jpg). Missing picks are selected in the Library.
]]
local LrApplication = import 'LrApplication'
local LrDialogs     = import 'LrDialogs'
local LrTasks       = import 'LrTasks'

local Common   = require 'Common'
local StudioUI = require 'StudioUI'

LrTasks.startAsyncTask( function()
    local s, opts = StudioUI.chooseSession( 'Check delivery', 'Check', { activeSources = true } )
    if not s then return end
    local data, err = Common.selections( s.code )
    if not data then return Common.alert( 'Couldn\'t get the client\'s picks', err, 'critical' ) end
    if not data.submitted then return Common.alert( 'No picks yet', 'The client hasn\'t sent their choices yet.' ) end
    local stems, online = Common.galleryStems( s.code )
    if not stems then return Common.alert( 'Couldn\'t read the gallery', online, 'critical' ) end

    local missing, missingFrames = {}, {}
    for _, p in ipairs( data.picks or {} ) do
        local found = false
        for _, st in ipairs( stems ) do
            if Common.matchesFrame( st, p.frame ) then found = true; break end
        end
        if not found then
            missing[ #missing + 1 ] = p.frame .. ( p.extra and ' (extra)' or '' )
            missingFrames[ #missingFrames + 1 ] = p.frame
        end
    end

    local total = #( data.picks or {} )
    if #missing == 0 then
        return Common.alert( 'Every pick is delivered', 'All ' .. total .. ' photos ' .. tostring( data.client_name or '' )
            .. ' chose are in their gallery (' .. online .. ' photos online).' )
    end

    local catalog = LrApplication.activeCatalog()
    local matched = Common.indexByFrame( Common.candidatePhotos( catalog, s, opts.useSelection ), missingFrames )
    local toSelect = {}
    for _, ph in pairs( matched ) do toSelect[ #toSelect + 1 ] = ph end
    local answer = LrDialogs.confirm( #missing .. ' of ' .. total .. ' picks are not in the gallery yet',
        table.concat( missing, ', ' ) .. '\n\nExport them with "Tweller Bookings - Auto Upload" → Final client gallery.',
        #toSelect > 0 and 'Select them in Lightroom' or 'OK', 'Close' )
    if answer == 'ok' and #toSelect > 0 then
        local cols
        catalog:withWriteAccessDo( 'Tweller Studio collections', function()
            cols = Common.ensureCollections( catalog, s.raw_dir and s or { date = s.date or '', client = data.client_name or s.code } )
        end, { timeout = 10 } )
        if cols then catalog:setActiveSources { cols.picks } end
        catalog:setSelectedPhotos( toSelect[ 1 ], toSelect )
    end
end )
