<?php
/** A stand-in for an S3-style bucket, for tests: BUCKET_DIR=/tmp/bucket php -S localhost:8140 tests/fake-bucket.php
 * While a file named "down" is in the folder, it answers 503. */
$dir = getenv( 'BUCKET_DIR' ) or exit( 'Set BUCKET_DIR' );
if ( is_file( "$dir/down" ) ) { http_response_code( 503 ); exit; }
if ( strpos( $_SERVER['HTTP_AUTHORIZATION'] ?? '', 'AWS4-HMAC-SHA256 ' ) !== 0 && empty( $_GET['X-Amz-Signature'] ) ) { http_response_code( 403 ); exit; }
$file = $dir . '/' . md5( parse_url( $_SERVER['REQUEST_URI'], PHP_URL_PATH ) );
switch ( $_SERVER['REQUEST_METHOD'] ) {
    case 'PUT':
        $b = file_get_contents( 'php://input' );
        if ( ( $_SERVER['HTTP_CONTENT_MD5'] ?? '' ) !== base64_encode( md5( $b, true ) ) ) { http_response_code( 400 ); exit; }
        file_put_contents( $file, $b ); break;
    case 'DELETE': @unlink( $file ); http_response_code( 204 ); break;
    default: if ( ! is_file( $file ) ) { http_response_code( 404 ); exit; } header( 'Content-Length: ' . filesize( $file ) ); if ( $_SERVER['REQUEST_METHOD'] === 'GET' ) { header( 'Content-Type: image/jpeg' ); readfile( $file ); }
}
