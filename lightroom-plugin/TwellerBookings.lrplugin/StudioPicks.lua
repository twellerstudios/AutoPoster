--[[
    Library › Plug-in Extras › Tweller Studio: Sync client picks

    Reads the client's choices and marks the matching RAWs:
      Pick flag · ★1 + Blue = included in the package · ★2 + Purple = extra
      Metadata "Client pick" (Included #3 / Extra #12) and "Backdrop"
      Collection  Tweller Studio › date client › Client picks
    Photos the client no longer has chosen lose the marks this plug-in gave them.

    Where the choice comes from: the website, when the shoot is on it and the client has
    sent one; otherwise the choice saved in Tweller Studio ("Save their choice", no website
    needed), which the desktop app writes into the studio index on this PC.
]]
local LrApplication = import 'LrApplication'
local LrTasks       = import 'LrTasks'

local Common   = require 'Common'
local StudioUI = require 'StudioUI'
local Picks    = require 'Picks'

LrTasks.startAsyncTask( function()
    local s, opts = StudioUI.chooseSession( 'Sync client picks', 'Sync picks', { activeSources = true } )
    if not s then return end
    local online = s.code and s.code ~= '' and not s.code:match( '^LOCAL%-' )
    local saved = s.choice and #( s.choice.picks or {} ) > 0 and s.choice or nil   -- the copy on this PC

    local data, err, source = nil, nil, 'website'
    if online and Common.trim( Common.prefs().apiKey ) ~= '' then
        data, err = Common.selections( s.code )
    end
    if ( not data or not data.submitted ) and saved then
        -- chosen in the studio (or the website can't be reached): use the choice saved on this PC
        source = saved.source == 'website' and 'saved' or 'studio'
        data = { submitted = true, picks = saved.picks, extras = saved.extras, client_name = s.client }
    end
    if not data then
        if not online then
            Common.alert( 'No choice saved yet', 'This shoot is on this PC only. In Tweller Studio, press Save their choice '
                .. '(or sync the shoot to the website and let the client choose there), then run this again.', 'warning' )
        else
            Common.alert( 'Couldn\'t get the client\'s picks', err or 'Set the website and API key in Plug-in Manager.', 'critical' )
        end
        return
    end
    local who = data.client_name or s.client or Common.sessionTitle( s )
    if not data.submitted then
        Common.alert( 'No picks yet', who .. ' hasn\'t sent their choices yet (' .. tostring( data.proof_count or 0 )
            .. ' proofs are online). Try again when they have, or save their choice in Tweller Studio.' )
        return
    end

    if s.raw_dir then Common.importSession( s, true ) end -- make sure every RAW that has arrived is in the catalog

    local r = Picks.apply( s, data, opts.useSelection, who )
    local ok, werr, nMatched, nExtra, cleared, cols, frames = r.ok, r.err, r.matched, r.extra, r.cleared, r.cols, r.frames
    if not ok then
        Common.alert( 'Couldn\'t mark the picks', 'Lightroom was busy or refused the change:\n' .. tostring( werr ) .. '\n\nTry again in a moment.', 'critical' )
        return
    end
    if cols then catalog:setActiveSources { cols.picks } end

    local missing = r.missing
    local from = ( source == 'studio' and ' in the studio' ) or ( source == 'saved' and ' (from the copy on this PC; the website didn\'t answer)' ) or ''
    local msg = who .. ' chose ' .. #frames .. ' photo(s)' .. from .. '. ' .. nMatched .. ' are marked in Lightroom'
        .. ( nExtra > 0 and ( ' (' .. nExtra .. ' extra, purple)' ) or '' ) .. '.'
    local ex = data.extras or {}
    if ( ex.amount or 0 ) > 0 then
        msg = msg .. '\n\nExtras: TT$' .. tostring( ex.amount ) .. ( ex.paid and ' · paid' or ( ' · TT$' .. tostring( ex.due ) .. ' still due' ) )
    end
    if cleared > 0 then msg = msg .. '\n' .. cleared .. ' photo(s) no longer chosen were unmarked.' end
    if #missing > 0 then
        msg = msg .. '\n\nNot found in Lightroom (' .. #missing .. '): ' .. table.concat( missing, ', ', 1, math.min( #missing, 12 ) )
            .. ( #missing > 12 and ' …' or '' )
            .. '\nTheir RAWs may still be on the card or copying. Import them, or select their folder in the Library and run this again with "Also look in the folders selected".'
        Common.alert( 'Client picks synced, with gaps', msg, 'warning' )
    else
        Common.alert( 'Client picks synced', msg .. '\n\nThey are in the "Client picks" collection. Edit one, then Sync Settings to the rest.' )
    end
end )
