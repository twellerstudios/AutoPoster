#!/usr/bin/env bash
# Runs the app's drive code (mobile/native) on this computer.
#   tests/drive-test.sh check HOST FOLDER    compare the share "Public" with FOLDER on disk
#   tests/drive-test.sh peek                 the finder of small pictures inside photos; needs no server
#   tests/drive-test.sh open HOST [USER PASS]   what connecting says (HOST may be "")
#   tests/drive-test.sh drop HOST            stop the server when told to, then start it
#   tests/drive-test.sh cloud HOST URL       send photos from the drive to tests/fake-bucket.php at URL
#   tests/drive-test.sh serve PORT           the app's calls over HTTP, to try its pages in a browser
# HOST needs an SMB server with a "Public" share guests can read. The libraries
# are the ones the app build uses, so build the app once first.
set -euo pipefail
cd "$(dirname "$0")/.."
JDK="${JAVA_HOME:-/usr/lib/jvm/java-17-openjdk-amd64}"
OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
CP="$OUT"
V="$(sed -n "s/.*jcifs-ng:\\([0-9.]*\\)'.*/\\1/p" mobile/scripts/patch-android.js)"
for jar in "jcifs-ng-$V.jar" 'bcprov-jdk15on-1.69.jar' 'slf4j-api-1.7.3*.jar'; do
  f="$(find "${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2" -name "$jar" 2>/dev/null | head -1)"
  [ -n "$f" ] || { echo "Missing $jar. Build the app first: bash scripts/build-apk.sh"; exit 1; }
  CP="$CP:$f"
done
"$JDK/bin/javac" -nowarn -encoding UTF-8 -cp "$CP" -d "$OUT" mobile/native/{CloudPut,DriveClient,DriveStream,PhotoPeek}.java tests/DriveTest.java
LC_ALL=C.UTF-8 "$JDK/bin/java" -cp "$CP" com.twellerstudios.bookings.DriveTest "$@"
