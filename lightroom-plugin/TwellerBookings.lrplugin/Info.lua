return {
    LrSdkVersion        = 10.0,
    LrSdkMinimumVersion = 6.0,
    LrToolkitIdentifier = 'com.twellerstudios.lightroom.bookings',
    LrPluginName        = 'Tweller Bookings - Auto Upload',
    LrPluginInfoUrl     = 'https://twellerstudios.com',

    LrExportServiceProvider = {
        title                = 'Tweller Bookings - Auto Upload',
        file                 = 'TwellerBookingsExport.lua',
        builtInPresetsDir    = 'presets',
    },

    -- Library > Plug-in Extras, and File > Plug-in Extras
    LrLibraryMenuItems = {
        { title = 'Get Purchased Originals...', file = 'GetOriginals.lua' },
        { title = 'Get RAW Files...', file = 'GetRaws.lua' },
    },
    LrExportMenuItems = {
        { title = 'Get Purchased Originals...', file = 'GetOriginals.lua' },
        { title = 'Get RAW Files...', file = 'GetRaws.lua' },
    },

    VERSION = { major = 2, minor = 8, revision = 1 },
}
