--[[ Just enough JSON decoding for the website's replies. ]]

local ESC = { b = '\b', f = '\f', n = '\n', r = '\r', t = '\t' }

local function utf8char( n )
    if n < 0x80 then return string.char( n ) end
    if n < 0x800 then return string.char( 0xC0 + math.floor( n / 64 ), 0x80 + n % 64 ) end
    if n < 0x10000 then
        return string.char( 0xE0 + math.floor( n / 4096 ), 0x80 + math.floor( n / 64 ) % 64, 0x80 + n % 64 )
    end
    return string.char( 0xF0 + math.floor( n / 262144 ), 0x80 + math.floor( n / 4096 ) % 64, 0x80 + math.floor( n / 64 ) % 64, 0x80 + n % 64 )
end

local value

local function skip( s, i ) return s:find( '[^ \t\r\n]', i ) or #s + 1 end

local function str( s, i )
    local out = {}
    i = i + 1
    while true do
        local j = s:find( '["\\]', i )
        if not j then error( 'unfinished text' ) end
        out[#out + 1] = s:sub( i, j - 1 )
        if s:sub( j, j ) == '"' then return table.concat( out ), j + 1 end
        local c = s:sub( j + 1, j + 1 )
        if c == 'u' then
            local n = tonumber( s:sub( j + 2, j + 5 ), 16 ) or 63
            i = j + 6
            if n >= 0xD800 and n < 0xDC00 then
                local lo = tonumber( s:match( '^\\u(%x%x%x%x)', i ) or '', 16 )
                if lo then n = 0x10000 + ( n - 0xD800 ) * 1024 + ( lo - 0xDC00 ); i = i + 6 end
            end
            out[#out + 1] = utf8char( n )
        else
            out[#out + 1] = ESC[c] or c
            i = j + 2
        end
    end
end

value = function( s, i )
    i = skip( s, i )
    local c = s:sub( i, i )
    if c == '"' then return str( s, i ) end
    if c == '{' or c == '[' then
        local out, close = {}, c == '{' and '}' or ']'
        i = skip( s, i + 1 )
        if s:sub( i, i ) == close then return out, i + 1 end
        while true do
            local k, v
            if c == '{' then
                k, i = str( s, skip( s, i ) )
                i = skip( s, i )
                if s:sub( i, i ) ~= ':' then error( 'expected :' ) end
                i = i + 1
            end
            v, i = value( s, i )
            if k then out[k] = v else out[#out + 1] = v end
            i = skip( s, i )
            local d = s:sub( i, i )
            if d == close then return out, i + 1 end
            if d ~= ',' then error( 'expected , or ' .. close ) end
            i = i + 1
        end
    end
    for word, v in pairs( { ['true'] = true, ['false'] = false } ) do
        if s:sub( i, i + #word - 1 ) == word then return v, i + #word end
    end
    if s:sub( i, i + 3 ) == 'null' then return nil, i + 4 end
    local num = s:match( '^-?[%d%.eE+-]+', i )
    if not num then error( 'unexpected reply' ) end
    return tonumber( num ), i + #num
end

return {
    --- Returns the decoded value, or nil when the text is not JSON.
    decode = function( s )
        local ok, v = pcall( function() return ( value( s, 1 ) ) end )
        return ok and v or nil
    end,
}
