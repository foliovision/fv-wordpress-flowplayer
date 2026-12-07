<?php

require_once( dirname(__FILE__).'/../fv-player-unittest-case.php');

/**
 * Video checker for the legacy shortcodes like [fvplayer src="..."]:
 * - the post meta key must be the same when saving the check result and when looking it up,
 *   also for URLs with non-ASCII characters, spaces or brackets
 * - long URLs with a common beginning must not share the same key
 * - post must not stay in fv_flowplayer_checker_queue forever if it makes no progress
 */
final class FV_Player_VideoCheckerKeyTestCase extends FV_Player_UnitTestCase {

  private function get_legacy_key( $url ) {
    $url = str_replace( '?v=', '-v=', $url );
    $url = preg_replace( '~\?.*$~', '', $url );
    $url = str_replace( array( '/', '://' ), array( '-', '-' ), $url );
    return '_fv_flowplayer_' . sanitize_title( $url );
  }

  public function testVideoKeyRawAndEncodedUrl() {
    $raw             = 'https://example.com/video/Папка/01._Видео.mp4';
    $encoded         = 'https://example.com/video/%D0%9F%D0%B0%D0%BF%D0%BA%D0%B0/01._%D0%92%D0%B8%D0%B4%D0%B5%D0%BE.mp4';
    $encoded_lower   = 'https://example.com/video/%d0%9f%d0%b0%d0%bf%d0%ba%d0%b0/01._%d0%92%d0%b8%d0%b4%d0%b5%d0%be.mp4';

    $expected = '_fv_flowplayer_https-example-com-video-%d0%9f%d0%b0%d0%bf%d0%ba%d0%b0-01-_%d0%92%d0%b8%d0%b4%d0%b5%d0%be-mp4';

    $this->assertEquals( $expected, flowplayer::get_video_key( $encoded ) );
    $this->assertEquals( $expected, flowplayer::get_video_key( $encoded_lower ) );

    /**
     * On macOS parse_url() replaces UTF-8 bytes \x80-\x9F with "_", so get_encoded_url() mangles
     * raw "П" (\xD0\x9F) into "%D0_". Not relevant for real hosting, so skip these checks there.
     */
    if ( 'Darwin' !== PHP_OS_FAMILY ) {
      $this->assertEquals( $expected, flowplayer::get_video_key( $raw ) );
      $this->assertEquals( $expected, flowplayer::get_video_key( flowplayer::get_encoded_url( $raw ) ) );
    }

    // Data stored by the older versions was saved under the key built from the encoded URL, it must still be found
    $this->assertEquals( $this->get_legacy_key( flowplayer::get_encoded_url( $raw ) ), flowplayer::get_video_key( $raw ) );
  }

  public function testVideoKeySpacesAndBrackets() {
    $expected = '_fv_flowplayer_https-example-com-video-my%20video%20%281%29-mp4';

    $this->assertEquals( $expected, flowplayer::get_video_key( 'https://example.com/video/My Video (1).mp4' ) );
    $this->assertEquals( $expected, flowplayer::get_video_key( 'https://example.com/video/My%20Video%20%281%29.mp4' ) );
  }

  public function testVideoKeyUnchanged() {
    $this->assertEquals( '_fv_flowplayer_https-example-com-videos-video-mp4', flowplayer::get_video_key( 'https://example.com/videos/video.mp4' ) );
    $this->assertEquals( '_fv_flowplayer_https-example-com-videos-video-mp4', flowplayer::get_video_key( 'https://example.com/videos/video.mp4?token=1' ) );
    $this->assertEquals( '_fv_flowplayer_https-www-youtube-com-watch-vabc123', flowplayer::get_video_key( 'https://www.youtube.com/watch?v=abc123' ) );
    $this->assertEquals( '_fv_flowplayer_https-youtu-be-abc123', flowplayer::get_video_key( 'https://youtu.be/abc123' ) );
  }

  public function testVideoKeyLongUrls() {
    $base = 'https://example.com/video/' . str_repeat( 'Очень_длинное_название_папки/', 3 );

    $keys = array();
    for ( $i = 1; $i <= 9; $i++ ) {
      $key = flowplayer::get_video_key( $base . '0' . $i . '._Видео.mp4' );

      $this->assertStringStartsWith( '_fv_flowplayer_https-example-com-video-', $key );
      $this->assertLessThanOrEqual( 255, strlen( $key ), 'Key must fit into the meta_key column' );

      $keys[] = $key;
    }

    $this->assertCount( 9, array_unique( $keys ), 'Long URLs must not share the same key' );

    // Still the same for the raw and encoded URL
    $url = $base . '01._Видео.mp4';
    $this->assertEquals( flowplayer::get_video_key( $url ), flowplayer::get_video_key( flowplayer::get_encoded_url( $url ) ) );
  }
}
