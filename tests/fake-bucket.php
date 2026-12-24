<?php
/** A stand-in for an S3-style bucket, for tests: BUCKET_DIR=/tmp/bucket php -S localhost:8140 tests/fake-bucket.php
 * While a file named "down" is in the folder, it answers 503. A file named "half" makes it keep only half of an upload.
 * As Backblaze does, it only really deletes a file when its version is named; the others are listed in a file beside the folder, <folder>-kept. */
$dir = getenv( 'BUCKET_DIR' ) or exit( 'Set BUCKET_DIR' );
if ( is_file( "$dir/down" ) ) { http_response_code( 503 ); exit; }
if ( strpos( $_SERVER['HTTP_AUTHORIZATION'] ?? '', 'AWS4-HMAC-SHA256 ' ) !== 0 && empty( $_GET['X-Amz-Signature'] ) ) { http_response_code( 403 ); exit; }
$file = $dir . '/' . md5( parse_url( $_SERVER['REQUEST_URI'], PHP_URL_PATH ) );
switch ( $_SERVER['REQUEST_METHOD'] ) {
    case 'PUT':
        $b = file_get_contents( 'php://input' );
        // Sent straight from the phone to a signed address: there is no Content-MD5, the phone compares the ETag.
        if ( empty( $_GET['X-Amz-Signature'] ) && ( $_SERVER['HTTP_CONTENT_MD5'] ?? '' ) !== base64_encode( md5( $b, true ) ) ) { http_response_code( 400 ); exit; }
        header( 'ETag: "' . md5( $b ) . '"' );
        file_put_contents( $file, is_file( "$dir/half" ) ? substr( $b, 0, strlen( $b ) >> 1 ) : $b ); break;
    case 'POST':
        $bucket = rtrim( parse_url( $_SERVER['REQUEST_URI'], PHP_URL_PATH ), '/' );
        foreach ( simplexml_load_string( file_get_contents( 'php://input' ) )->Object as $o ) {
            @unlink( $dir . '/' . md5( $bucket . '/' . implode( '/', array_map( 'rawurlencode', explode( '/', (string) $o->Key ) ) ) ) );
            if ( (string) $o->VersionId === '' ) file_put_contents( "$dir-kept", $o->Key . "\n", FILE_APPEND );
        }
        echo '<DeleteResult/>'; break;
    case 'DELETE': @unlink( $file ); http_response_code( 204 ); break;
    default: if ( ! is_file( $file ) ) { http_response_code( 404 ); exit; } header( 'x-amz-version-id: v' . filemtime( $file ) ); header( 'Content-Length: ' . filesize( $file ) ); if ( $_SERVER['REQUEST_METHOD'] === 'GET' ) { header( 'Content-Type: image/jpeg' ); readfile( $file ); }
}
