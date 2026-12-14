<?php

abstract class FV_Player_Ajax_UnitTestCase extends WP_Ajax_UnitTestCase {

  protected $backupGlobals = false;
  protected $restore;

  protected function setUp(): void {
    parent::setUp();

    global $fv_fp;
    $this->restore = $fv_fp->conf;

    //  somehow this got hooked in again after being removed in WP_Ajax_UnitTestCase::setUpBeforeClass() already
    remove_action( 'admin_init', '_maybe_update_core' );
    remove_action( 'admin_init', '_maybe_update_plugins' );
    remove_action( 'admin_init', '_maybe_update_themes' );
  }

  public function _handleAjax( $action ) {
    add_action(
      'admin_init',
      function() {
        remove_action( 'admin_init', 'send_frame_options_header', 10, 0 );
      },
      0
    );

    parent::_handleAjax( $action );
  }

  public function fix_newlines( $html ) {
    $html = preg_replace( '/"wpfp_[0-9a-z]+"/', '"wpfp_some-test-hash"', $html);
    $html = preg_replace( '/"wpfp_[0-9a-z]+_playlist"/', '"wpfp_some-test-hash_playlist"', $html);
    $html = preg_replace( '~<input type="hidden" id="([^"]*?)nonce" name="([^"]*?)nonce" value="([^"]*?)" />~', '<input type="hidden" id="$1nonce" name="$2nonce" value="XYZ" />', $html);
    $html = preg_replace( "~nonce: '([^']*?)'~", "nonce: 'XYZ'", $html);

    // testProfileScreen
    $html = preg_replace( '~fv_ytplayer_[a-z0-9]+~', 'fv_ytplayer_XYZ', $html);
    $html = preg_replace( '~fv_vimeo_[a-z0-9]+~', 'fv_vimeo_XYZ', $html);
    $html = preg_replace( '~<input type="hidden" id="fv-player-custom-videos-_fv_player_user_video-0" name="fv-player-custom-videos-_fv_player_user_video-0" value="[^"]*?" />~', '<input type="hidden" id="fv-player-custom-videos-_fv_player_user_video-0" name="fv-player-custom-videos-_fv_player_user_video-0" value="XYZ" />', $html);

    $html = preg_replace( '~convert_jwplayer=[a-z0-9]+~', 'convert_jwplayer=XYZ', $html);
    $html = preg_replace( '~_wpnonce=[a-z0-9]+~', '_wpnonce=XYZ', $html);

    $html = explode("\n",$html);
    foreach( $html AS $k => $v ) {
      if( trim($v) == '' ) unset($html[$k]);
    }
    $html = implode( "\n", array_map('trim',$html) );

    $html = preg_replace( '~\t~', '', $html );
    return $html;
  }

  protected function tearDown(): void {
    parent::tearDown();

    global $fv_fp;
    $fv_fp->conf = $this->restore;
  }

}
