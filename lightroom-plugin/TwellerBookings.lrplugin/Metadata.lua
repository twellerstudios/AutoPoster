--[[
    Tweller Studio fields shown in Lightroom's Metadata panel and usable in
    smart collections: which shoot a photo came from, its frame id, and the
    client's pick (included / extra, with their order and backdrop).
]]
return {
    metadataFieldsForPhotos = {
        { id = 'sessionCode', title = 'Shoot code',  dataType = 'string', searchable = true, browsable = true, readOnly = true },
        { id = 'frame',       title = 'Frame',       dataType = 'string', searchable = true, browsable = false, readOnly = true },
        { id = 'clientPick',  title = 'Client pick', dataType = 'string', searchable = true, browsable = true, readOnly = true },
        { id = 'backdrop',    title = 'Backdrop',    dataType = 'string', searchable = true, browsable = true, readOnly = true },
    },
    schemaVersion = 1,
}
