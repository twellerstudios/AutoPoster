--[[
    Runs when Lightroom loads the plug-in: starts Studio Sync (auto-import of
    the shoot's RAWs as they arrive from the camera) if it is switched on.
]]
local LrTasks = import 'LrTasks'
local StudioSync = require 'StudioSync'

LrTasks.startAsyncTask( function()
    StudioSync.startIfEnabled()
end )
