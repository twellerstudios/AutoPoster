--[[
    Settings in File › Plug-in Manager › Tweller Bookings: the website and
    API key (shared with the export dialog), the Tweller Studio photos
    folder, and Studio Sync options.
]]
local LrDialogs = import 'LrDialogs'
local LrTasks   = import 'LrTasks'
local LrView    = import 'LrView'
local LrColor   = import 'LrColor'

local Common     = require 'Common'
local StudioSync = require 'StudioSync'

local KEYS = { 'siteUrl', 'apiKey', 'photosRoot', 'autoImport', 'importJpgWithoutRaw', 'developPreset', 'keywordBackdrops' }

local provider = {}

local function fill( props )
    local p = Common.prefs()
    for _, k in ipairs( KEYS ) do if props[ k ] == nil then props[ k ] = p[ k ] end end
end

function provider.startDialog( props )
    fill( props )
    props.testStatus = ''
end

function provider.endDialog( props )
    local p = Common.prefs()
    for _, k in ipairs( KEYS ) do if props[ k ] ~= nil then p[ k ] = props[ k ] end end
    p.siteUrl = Common.trim( p.siteUrl ):gsub( '/+$', '' )
    p.apiKey = Common.trim( p.apiKey )
    if p.autoImport then StudioSync.startIfEnabled() else StudioSync.stop() end
end

function provider.sectionsForTopOfDialog( f, props )
    fill( props )
    local bind = LrView.bind
    local muted = LrColor( 0.45, 0.45, 0.45 )
    return {
        {
            title = 'Tweller Bookings website',
            f:column {
            bind_to_object = props,
            spacing = f:control_spacing(),
            f:row {
                f:static_text { title = 'Website:', width = 110, alignment = 'right' },
                f:edit_field { value = bind 'siteUrl', width_in_chars = 36 },
            },
            f:row {
                f:static_text { title = 'API key:', width = 110, alignment = 'right' },
                f:password_field { value = bind 'apiKey', width_in_chars = 36,
                    tooltip = 'Tweller Bookings → Settings → Automation on the website' },
            },
            f:row {
                f:static_text { title = '', width = 110 },
                f:push_button { title = 'Test connection', action = function()
                    LrTasks.startAsyncTask( function()
                        local p = Common.prefs()
                        local oldSite, oldKey = p.siteUrl, p.apiKey
                        p.siteUrl, p.apiKey = Common.trim( props.siteUrl ), Common.trim( props.apiKey )
                        props.testStatus = 'Checking…'
                        local data, err = Common.get( '/studio/ping' )
                        if data then
                            props.testStatus = 'Connected · Tweller Bookings ' .. tostring( data.plugin or '' )
                        else
                            props.testStatus = err
                            p.siteUrl, p.apiKey = oldSite, oldKey
                        end
                    end )
                end },
                f:static_text { title = bind 'testStatus', width_in_chars = 44, height_in_lines = 2 },
            },
            },
        },
        {
            title = 'Tweller Studio (tethered shoots)',
            f:column {
            bind_to_object = props,
            spacing = f:control_spacing(),
            f:row {
                f:static_text { title = 'Photos folder:', width = 110, alignment = 'right' },
                f:edit_field { value = bind 'photosRoot', width_in_chars = 36,
                    tooltip = 'The same folder as Settings → Photos folder in the Tweller Studio desktop app' },
                f:push_button { title = 'Browse…', action = function()
                    local d = LrDialogs.runOpenPanel { title = 'Tweller Studio photos folder', canChooseFiles = false,
                        canChooseDirectories = true, allowsMultipleSelection = false }
                    if d then props.photosRoot = d[ 1 ] end
                end },
            },
            f:row {
                f:static_text { title = '', width = 110 },
                f:checkbox { value = bind 'autoImport', title = 'Studio Sync: import RAWs into Lightroom while I shoot' },
            },
            f:row {
                f:static_text { title = '', width = 110 },
                f:checkbox { value = bind 'importJpgWithoutRaw', title = 'If a shoot has no RAWs, import its JPEGs instead' },
            },
            f:row {
                f:static_text { title = '', width = 110 },
                f:checkbox { value = bind 'keywordBackdrops', title = 'Keyword client picks with their chosen backdrop' },
            },
            f:row {
                f:static_text { title = 'Develop preset:', width = 110, alignment = 'right' },
                f:edit_field { value = bind 'developPreset', width_in_chars = 36,
                    tooltip = 'Optional: exact name of a develop preset applied to imported RAWs' },
            },
            f:row {
                f:static_text { title = '', width = 110 },
                f:static_text { title = 'Imports leave files where they are (the shoot folder). Nothing is copied or renamed.',
                    text_color = muted },
            },
            },
        },
    }
end

return provider
