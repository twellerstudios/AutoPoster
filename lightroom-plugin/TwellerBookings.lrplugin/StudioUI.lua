--[[ The session chooser shared by the Tweller Studio menu items. ]]
local LrBinding         = import 'LrBinding'
local LrDialogs         = import 'LrDialogs'
local LrFunctionContext = import 'LrFunctionContext'
local LrView            = import 'LrView'
local LrColor           = import 'LrColor'

local Common = require 'Common'

local StudioUI = {}

--- Returns session table, options table; or nil when cancelled.
--- opts.activeSources = show the "also look in the Library selection" option.
function StudioUI.chooseSession( title, actionVerb, opts )
    opts = opts or {}
    local index = Common.loadIndex()
    local active = Common.activeSession()
    local result
    LrFunctionContext.callWithContext( 'chooseSession', function( context )
        local f = LrView.osFactory()
        local props = LrBinding.makePropertyTable( context )
        local items = {}
        for i, s in ipairs( index ) do
            local extra = ''
            if s.picks_submitted then extra = '  ·  ' .. #( s.picks or {} ) .. ' picks' end
            items[ #items + 1 ] = { title = Common.sessionTitle( s ) .. '  ·  ' .. tostring( s.frames or 0 ) .. ' photos' .. extra, value = i }
        end
        props.choice = #items > 0 and 1 or 0
        if active then
            for i, s in ipairs( index ) do if s.folder == active.folder then props.choice = i end end
        end
        props.code = ''
        props.useSelection = opts.activeSources and #index == 0 or false
        local contents = f:column {
            bind_to_object = props,
            spacing = f:control_spacing(),
            f:static_text { title = #items > 0 and 'Shoot (from Tweller Studio on this PC):' or 'No Tweller Studio shoots found in the photos folder.' },
            #items > 0 and f:popup_menu { value = LrView.bind 'choice', items = items, width_in_chars = 50 } or f:spacer { height = 1 },
            f:static_text { title = 'Or type a shoot code (for shoots imported from the card):', text_color = LrColor( 0.4, 0.4, 0.4 ) },
            f:edit_field { value = LrView.bind 'code', width_in_chars = 50 },
            opts.activeSources and f:checkbox { value = LrView.bind 'useSelection',
                title = 'Also look in the folders / collections selected in the Library' } or f:spacer { height = 1 },
        }
        local button = LrDialogs.presentModalDialog { title = title, contents = contents, actionVerb = actionVerb }
        if button ~= 'ok' then return end
        local code = Common.trim( props.code )
        local s
        if code ~= '' then
            s = Common.findSession( code ) or { code = code, client = code, date = '' }
        elseif props.choice and props.choice > 0 then
            s = index[ props.choice ]
        end
        if s then result = { session = s, useSelection = props.useSelection } end
    end )
    if not result then return nil end
    return result.session, result
end

return StudioUI
