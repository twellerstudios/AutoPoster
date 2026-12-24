--[[
    Studio Sync: while Lightroom is open, import the RAWs Tweller Studio
    copies from the camera into the shoot being photographed now, in place
    (no copy), into Tweller Studio › date client › All RAWs.

    Quiet by design: it never interrupts with dialogs; problems go to the
    plug-in log. "Import shoot RAWs now" shows results.
]]
local LrTasks = import 'LrTasks'

local Common   = require 'Common'
local Pipeline = require 'Pipeline'

local StudioSync = { running = false, generation = 0, lastCount = 0, lastError = '' }

local INTERVAL = 12 -- seconds

function StudioSync.loop( gen )
    while StudioSync.running and StudioSync.generation == gen do
        local ok, err = LrTasks.pcall( function()
            local s = Common.activeSession()
            if s then
                local added, e = Common.importSession( s, true )
                if added and added > 0 then
                    StudioSync.lastCount = StudioSync.lastCount + added
                    Common.log( 'Studio Sync imported ' .. added .. ' from ' .. Common.sessionTitle( s ) )
                end
                StudioSync.lastError = e or ''
            end
        end )
        local okP, errP = LrTasks.pcall( Pipeline.step ) -- After the shoot: picks, renders, finals, sending
        if not okP then Common.log( 'pipeline error: ' .. tostring( errP ) ) end
        if not ok then
            StudioSync.lastError = tostring( err )
            Common.log( 'Studio Sync error: ' .. tostring( err ) )
        end
        LrTasks.sleep( INTERVAL )
    end
end

function StudioSync.start()
    StudioSync.generation = StudioSync.generation + 1
    StudioSync.running = true
    local gen = StudioSync.generation
    LrTasks.startAsyncTask( function() StudioSync.loop( gen ) end )
end

function StudioSync.stop()
    StudioSync.running = false
    StudioSync.generation = StudioSync.generation + 1
end

function StudioSync.startIfEnabled()
    if Common.prefs().autoImport and not StudioSync.running then StudioSync.start() end
end

return StudioSync
