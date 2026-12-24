--[[ Library › Plug-in Extras › Tweller Studio: Import shoot RAWs now ]]
local LrApplication = import 'LrApplication'
local LrTasks       = import 'LrTasks'

local Common   = require 'Common'
local StudioUI = require 'StudioUI'

LrTasks.startAsyncTask( function()
    local s = StudioUI.chooseSession( 'Import shoot RAWs', 'Import' )
    if not s then return end
    if not s.raw_dir then
        Common.alert( 'Tweller Studio', 'That shoot code is not in the Tweller Studio folder on this PC.\n\nImport its files from the card with Lightroom\'s Import, then use "Sync client picks".', 'warning' )
        return
    end
    local added, err = Common.importSession( s, false )
    local catalog = LrApplication.activeCatalog()
    if err then
        Common.alert( 'Tweller Studio', 'Imported ' .. added .. ' file(s), then stopped:\n' .. err, 'critical' )
        return
    end
    local cols
    catalog:withWriteAccessDo( 'Tweller Studio collections', function() cols = Common.ensureCollections( catalog, s ) end, { timeout = 10 } )
    if cols then catalog:setActiveSources { cols.all } end
    if added == 0 then
        Common.alert( 'Tweller Studio', 'Everything from ' .. Common.sessionTitle( s ) .. ' is already in Lightroom.' )
    else
        Common.alert( 'Tweller Studio', added .. ' file(s) imported from ' .. Common.sessionTitle( s ) .. '.\nThey stay in the shoot folder; nothing was copied.' )
    end
end )
