<?php
if ( ! defined( 'ABSPATH' ) ) exit;

/**
 * A ZIP written straight to the browser as it is read, with nothing built
 * on the server's disk first.
 *
 * The old downloads built a full copy of the gallery as a temporary .zip
 * before sending a byte: slow to start, and gigabytes of disk at a time. Here
 * every photo is "stored" (JPEGs don't compress), and its size and CRC-32 are
 * known up front, so the whole archive — and its exact Content-Length — is
 * laid out before streaming starts. Photos are read from the server's disk
 * or straight from the storage bucket, one after another.
 *
 * ZIP64 records are added once the archive passes 4 GB.
 *
 * Each entry: [
 *   'name' => path inside the zip,
 *   'size' => bytes (< 4 GB),
 *   'crc'  => CRC-32 as 8 hex digits (hash( 'crc32b' ) format),
 *   'time' => unix time,
 *   'read' => callable( callable $out ): int|WP_Error — writes the file's
 *             bytes through $out and returns how many it wrote,
 * ]
 */
class TwellerFlow2_Zip_Stream {

    const MAX32 = 0xFFFFFFFF;

    /** Tests only: write ZIP64 records even for a small archive. */
    public static $force_zip64 = false;

    /** Offsets, sizes and the total length of the archive for $entries. */
    public static function plan( array $entries ) {
        $offset = 0;
        $cd     = 0;
        $zip64  = self::$force_zip64 || count( $entries ) >= 0xFFFF;
        $rows   = array();
        foreach ( $entries as $e ) {
            $name   = (string) $e['name'];
            $big    = self::$force_zip64 || $offset >= self::MAX32;
            if ( $big ) $zip64 = true;
            $rows[] = array( 'offset' => $offset, 'big' => $big );
            $offset += 30 + strlen( $name ) + (int) $e['size'];
            $cd     += 46 + strlen( $name ) + ( $big ? 12 : 0 );
        }
        if ( $offset >= self::MAX32 || $cd >= self::MAX32 ) $zip64 = true;
        $length = $offset + $cd + ( $zip64 ? 56 + 20 : 0 ) + 22;
        return array( 'rows' => $rows, 'cd_offset' => $offset, 'cd_size' => $cd, 'zip64' => $zip64, 'length' => $length );
    }

    public static function length( array $entries ) {
        $p = self::plan( $entries );
        return $p['length'];
    }

    /**
     * Send the archive as the whole response and end the request.
     * $signal: the gallery page's "download started" cookie token.
     */
    public static function send( array $entries, $download_name, $signal = '' ) {
        $plan = self::plan( $entries );

        if ( function_exists( 'set_time_limit' ) ) { @set_time_limit( 0 ); }
        // No temp file to clean up any more: a visitor who leaves should stop
        // the transfer, not leave the server pulling photos for nobody.
        @ignore_user_abort( false );
        @ini_set( 'zlib.output_compression', 'Off' );

        $signal = preg_replace( '/[^A-Za-z0-9]/', '', (string) $signal );
        if ( $signal !== '' && ! headers_sent() ) {
            setcookie( 'tf2_dl', $signal, time() + 600, '/', '', is_ssl(), false );
        }
        if ( ! headers_sent() ) {
            nocache_headers();
            header( 'Content-Type: application/zip' );
            header( 'Content-Disposition: attachment; filename="' . str_replace( '"', '', $download_name ) . '"' );
            header( 'Content-Length: ' . $plan['length'] );
            header( 'X-Robots-Tag: noindex, nofollow' );
            header( 'X-Accel-Buffering: no' );
        }
        while ( ob_get_level() > 0 ) { ob_end_clean(); }

        self::write( $entries, $plan, function ( $bytes ) { echo $bytes; flush(); } );
        exit;
    }

    /**
     * Write the archive through $out. Returns true, or a WP_Error when a
     * photo could not be read in full (the archive is incomplete then).
     */
    public static function write( array $entries, $plan, $out ) {
        foreach ( $entries as $i => $e ) {
            $row  = $plan['rows'][ $i ];
            $name = (string) $e['name'];
            list( $dtime, $ddate ) = self::dos_time( (int) ( $e['time'] ?? time() ) );
            $crc  = (int) hexdec( (string) $e['crc'] );
            $size = (int) $e['size'];
            $ver  = $row['big'] ? 45 : 20;

            $out( pack( 'V' . 'vvvvv' . 'VVV' . 'vv',
                0x04034b50, $ver, 0x0800, 0, $dtime, $ddate,
                $crc, $size, $size,
                strlen( $name ), 0
            ) . $name );

            $wrote = call_user_func( $e['read'], $out );
            if ( is_wp_error( $wrote ) ) return $wrote;
            if ( (int) $wrote !== $size ) {
                return new WP_Error( 'zip_short', sprintf( '%s: expected %d bytes, read %d.', $name, $size, (int) $wrote ) );
            }
        }

        $cd = '';
        foreach ( $entries as $i => $e ) {
            $row   = $plan['rows'][ $i ];
            $name  = (string) $e['name'];
            list( $dtime, $ddate ) = self::dos_time( (int) ( $e['time'] ?? time() ) );
            $extra = $row['big'] ? pack( 'vvP', 0x0001, 8, $row['offset'] ) : '';
            $ver   = $row['big'] ? 45 : 20;
            $cd   .= pack( 'V' . 'vvvvvv' . 'VVV' . 'vvvvv' . 'VV',
                0x02014b50, 45, $ver, 0x0800, 0, $dtime, $ddate,
                (int) hexdec( (string) $e['crc'] ), (int) $e['size'], (int) $e['size'],
                strlen( $name ), strlen( $extra ), 0, 0, 0,
                0, $row['big'] ? self::MAX32 : $row['offset']
            ) . $name . $extra;
            if ( strlen( $cd ) > 1048576 ) { $out( $cd ); $cd = ''; }
        }
        $n = count( $entries );
        if ( $plan['zip64'] ) {
            $cd .= pack( 'VPvvVVPPPP', 0x06064b50, 44, 45, 45, 0, 0, $n, $n, $plan['cd_size'], $plan['cd_offset'] );
            $cd .= pack( 'VVPV', 0x07064b50, 0, $plan['cd_offset'] + $plan['cd_size'], 1 );
        }
        $cd .= pack( 'VvvvvVVv', 0x06054b50, 0, 0,
            min( $n, 0xFFFF ), min( $n, 0xFFFF ),
            $plan['zip64'] ? self::MAX32 : $plan['cd_size'],
            $plan['zip64'] ? self::MAX32 : $plan['cd_offset'],
            0
        );
        $out( $cd );
        return true;
    }

    /** A reader for a file on the server's disk. */
    public static function file_reader( $path ) {
        return function ( $out ) use ( $path ) {
            $fh = @fopen( $path, 'rb' );
            if ( ! $fh ) return new WP_Error( 'zip_open', 'Could not open ' . basename( $path ) );
            $n = 0;
            while ( ! feof( $fh ) ) {
                $buf = fread( $fh, 1048576 );
                if ( $buf === false ) break;
                if ( $buf === '' ) continue;
                $n += strlen( $buf );
                $out( $buf );
                if ( connection_aborted() ) break;
            }
            fclose( $fh );
            return $n;
        };
    }

    private static function dos_time( $ts ) {
        $t = getdate( $ts > 315532800 ? $ts : 315532800 );   // DOS dates start in 1980
        return array(
            ( $t['hours'] << 11 ) | ( $t['minutes'] << 5 ) | ( $t['seconds'] >> 1 ),
            ( ( $t['year'] - 1980 ) << 9 ) | ( $t['mon'] << 5 ) | $t['mday'],
        );
    }
}
