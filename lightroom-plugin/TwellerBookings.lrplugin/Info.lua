return {
    LrSdkVersion        = 10.0,
    LrSdkMinimumVersion = 6.0,
    LrToolkitIdentifier = 'com.twellerstudios.lightroom.bookings',
    LrPluginName        = 'Tweller Bookings + Studio',
    LrPluginInfoUrl     = 'https://twellerstudios.com',

    LrPluginInfoProvider = 'PluginInfo.lua',
    LrInitPlugin         = 'Init.lua',
    LrShutdownPlugin     = 'Shutdown.lua',
    LrMetadataProvider   = 'Metadata.lua',

    LrExportServiceProvider = {
        title                = 'Tweller Bookings - Auto Upload',
        file                 = 'TwellerBookingsExport.lua',
        builtInPresetsDir    = 'presets',
    },

    -- Library › Plug-in Extras
    LrLibraryMenuItems = {
        { title = 'Mark Client Picks', file = 'MarkPicksMenu.lua' },
        { title = 'Get Purchased Originals...', file = 'GetOriginals.lua' },
        { title = 'Get RAW Files...', file = 'GetRaws.lua' },
        { title = 'Tweller Studio: Sync client picks',      file = 'StudioPicks.lua' },
        { title = 'Tweller Studio: Import shoot RAWs now',  file = 'StudioImport.lua' },
        { title = 'Tweller Studio: Check delivery',         file = 'StudioCheck.lua' },
        { title = 'Tweller Studio: Studio Sync on / off',   file = 'StudioAuto.lua' },
    },
    -- File › Plug-in Extras (same tools)
    LrExportMenuItems = {
        { title = 'Mark Client Picks', file = 'MarkPicksMenu.lua' },
        { title = 'Get Purchased Originals...', file = 'GetOriginals.lua' },
        { title = 'Get RAW Files...', file = 'GetRaws.lua' },
        { title = 'Tweller Studio: Sync client picks',      file = 'StudioPicks.lua' },
        { title = 'Tweller Studio: Import shoot RAWs now',  file = 'StudioImport.lua' },
        { title = 'Tweller Studio: Check delivery',         file = 'StudioCheck.lua' },
        { title = 'Tweller Studio: Studio Sync on / off',   file = 'StudioAuto.lua' },
    },

    VERSION = { major = 3, minor = 4, revision = 1 },
}
