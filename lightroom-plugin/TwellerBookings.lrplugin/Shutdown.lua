--[[ Lightroom is closing or the plug-in is being reloaded: stop Studio Sync's loop. ]]
local StudioSync = require 'StudioSync'

return {
    LrShutdownFunction = function( doneFunction, progressFunction )
        StudioSync.stop()
        doneFunction()
    end,
}
