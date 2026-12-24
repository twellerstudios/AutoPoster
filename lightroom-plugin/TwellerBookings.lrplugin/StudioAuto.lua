--[[ Library › Plug-in Extras › Tweller Studio: Studio Sync on / off ]]
local LrTasks = import 'LrTasks'

local Common     = require 'Common'
local StudioSync = require 'StudioSync'

LrTasks.startAsyncTask( function()
    local p = Common.prefs()
    if StudioSync.running then
        StudioSync.stop()
        p.autoImport = false
        Common.alert( 'Studio Sync is off', 'RAWs from Tweller Studio will not be imported automatically.\nUse "Import shoot RAWs now" when you want them.' )
    else
        p.autoImport = true
        StudioSync.start()
        local s = Common.activeSession()
        Common.alert( 'Studio Sync is on', 'New RAWs are imported every few seconds while Lightroom is open'
            .. ( s and ( ', into ' .. Common.sessionTitle( s ) .. '.' ) or '.\n(No shoot is open in Tweller Studio right now.)' ) )
    end
end )
