--[[
    A small, strict JSON decoder (and a minimal encoder) for the plug-in.
    Replaces pattern-matching on response bodies, which broke on nested
    objects and escaped characters. Returns nil, message on bad input.
]]

local Json = {}

local escapes = { ['"'] = '"', ['\\'] = '\\', ['/'] = '/', b = '\b', f = '\f', n = '\n', r = '\r', t = '\t' }

local function utf8char( cp )
    if cp < 0x80 then return string.char( cp ) end
    if cp < 0x800 then return string.char( 0xC0 + math.floor( cp / 0x40 ), 0x80 + cp % 0x40 ) end
    if cp < 0x10000 then
        return string.char( 0xE0 + math.floor( cp / 0x1000 ), 0x80 + math.floor( cp / 0x40 ) % 0x40, 0x80 + cp % 0x40 )
    end
    return string.char( 0xF0 + math.floor( cp / 0x40000 ), 0x80 + math.floor( cp / 0x1000 ) % 0x40,
        0x80 + math.floor( cp / 0x40 ) % 0x40, 0x80 + cp % 0x40 )
end

local function skip( s, i )
    local _, e = s:find( '^[ \t\r\n]*', i )
    return e + 1
end

local parseValue

local function parseString( s, i )
    -- s:sub(i,i) == '"'
    local out, j = {}, i + 1
    while true do
        local c = s:sub( j, j )
        if c == '' then error( 'unterminated string' ) end
        if c == '"' then return table.concat( out ), j + 1 end
        if c == '\\' then
            local n = s:sub( j + 1, j + 1 )
            if n == 'u' then
                local hex = s:sub( j + 2, j + 5 )
                local cp = tonumber( hex, 16 )
                if not cp then error( 'bad unicode escape' ) end
                j = j + 6
                if cp >= 0xD800 and cp <= 0xDBFF and s:sub( j, j + 1 ) == '\\u' then
                    local lo = tonumber( s:sub( j + 2, j + 5 ), 16 )
                    if lo and lo >= 0xDC00 and lo <= 0xDFFF then
                        cp = 0x10000 + ( cp - 0xD800 ) * 0x400 + ( lo - 0xDC00 )
                        j = j + 6
                    end
                end
                out[ #out + 1 ] = utf8char( cp )
            else
                local e = escapes[ n ]
                if not e then error( 'bad escape' ) end
                out[ #out + 1 ] = e
                j = j + 2
            end
        else
            local k = s:find( '["\\]', j )
            if not k then error( 'unterminated string' ) end
            out[ #out + 1 ] = s:sub( j, k - 1 )
            j = k
        end
    end
end

local function parseNumber( s, i )
    local num = s:match( '^-?%d+%.?%d*[eE]?[-+]?%d*', i )
    if not num or num == '' then error( 'bad number' ) end
    return tonumber( num ), i + #num
end

local function parseArray( s, i )
    local arr, n = {}, 0
    i = skip( s, i + 1 )
    if s:sub( i, i ) == ']' then return arr, i + 1 end
    while true do
        local v
        v, i = parseValue( s, i )
        n = n + 1
        arr[ n ] = v
        i = skip( s, i )
        local c = s:sub( i, i )
        if c == ']' then return arr, i + 1 end
        if c ~= ',' then error( 'expected , or ]' ) end
        i = skip( s, i + 1 )
    end
end

local function parseObject( s, i )
    local obj = {}
    i = skip( s, i + 1 )
    if s:sub( i, i ) == '}' then return obj, i + 1 end
    while true do
        if s:sub( i, i ) ~= '"' then error( 'expected a key' ) end
        local k
        k, i = parseString( s, i )
        i = skip( s, i )
        if s:sub( i, i ) ~= ':' then error( 'expected :' ) end
        local v
        v, i = parseValue( s, skip( s, i + 1 ) )
        obj[ k ] = v
        i = skip( s, i )
        local c = s:sub( i, i )
        if c == '}' then return obj, i + 1 end
        if c ~= ',' then error( 'expected , or }' ) end
        i = skip( s, i + 1 )
    end
end

parseValue = function( s, i )
    i = skip( s, i )
    local c = s:sub( i, i )
    if c == '{' then return parseObject( s, i ) end
    if c == '[' then return parseArray( s, i ) end
    if c == '"' then return parseString( s, i ) end
    if c == '-' or c:match( '%d' ) then return parseNumber( s, i ) end
    if s:sub( i, i + 3 ) == 'true' then return true, i + 4 end
    if s:sub( i, i + 4 ) == 'false' then return false, i + 5 end
    if s:sub( i, i + 3 ) == 'null' then return nil, i + 4 end
    error( 'unexpected character at ' .. i )
end

--- Decode a JSON string. Returns value or nil, error message.
function Json.decode( s )
    if type( s ) ~= 'string' or s == '' then return nil, 'empty response' end
    -- Some hosts print a BOM or PHP notices before the JSON: start at the first { or [.
    local start = s:find( '[%{%[]' )
    if not start then return nil, 'not JSON' end
    local ok, value = pcall( function()
        local v = parseValue( s, start )
        return v
    end )
    if not ok then return nil, tostring( value ) end
    return value
end

local function esc( str )
    return '"' .. str:gsub( '[%c"\\]', function( c )
        local map = { ['"'] = '\\"', ['\\'] = '\\\\', ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t' }
        return map[ c ] or string.format( '\\u%04x', c:byte() )
    end ) .. '"'
end

--- Encode simple tables (string keys = object, 1..n = array).
function Json.encode( v )
    local t = type( v )
    if t == 'nil' then return 'null' end
    if t == 'boolean' or t == 'number' then return tostring( v ) end
    if t == 'string' then return esc( v ) end
    if #v > 0 or next( v ) == nil then
        local parts = {}
        for i = 1, #v do parts[ i ] = Json.encode( v[ i ] ) end
        return '[' .. table.concat( parts, ',' ) .. ']'
    end
    local parts = {}
    for k, val in pairs( v ) do parts[ #parts + 1 ] = esc( tostring( k ) ) .. ':' .. Json.encode( val ) end
    return '{' .. table.concat( parts, ',' ) .. '}'
end

return Json
