local LrTasks = import 'LrTasks'
local Mark = require 'MarkPicks'

LrTasks.startAsyncTask( function() Mark.menu() end )
