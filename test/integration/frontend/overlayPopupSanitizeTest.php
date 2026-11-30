<?php

require_once( dirname(__FILE__).'/../fv-player-unittest-case.php');

/**
 * Overlay and popup HTML from the shortcode can be put into a post by any
 * author, like a Contributor. It is Base64 and HTML entity decoded before use,
 * so WordPress kses on post save does not help. It must be sanitized on output,
 * see flowplayer_frontend::sanitize_overlay_popup_html().
 */
final class FV_Player_OverlayPopupSanitizeTest extends FV_Player_UnitTestCase {

  private $safe_html = '<a href="https://foliovision.com/">Visit <strong>us</strong></a>';

  private $settings_popup_html = '<div class="from-settings"><script src="https://cdn.site.com/ad.js" async></script></div>';

  protected function setUp(): void {
    parent::setUp();

    global $post;
    $post = get_post( $this->factory->post->create( array(
      'post_content' => '[fvplayer src="https://cdn.site.com/video.mp4"]'
    ) ) );

    // Popup made by admin in settings, it may use scripts
    update_option( 'fv_player_popups', array( 1 => array(
      'name'     => '',
      'html'     => $this->settings_popup_html,
      'css'      => '',
      'disabled' => '0',
    ) ) );
  }

  protected function tearDown(): void {
    delete_option( 'fv_player_popups' );

    parent::tearDown();
  }

  private function get_data_html( $output, $attribute ) {
    $this->assertSame( 1, preg_match( '~' . $attribute . '="(.*?)"~', $output, $match ), 'Expected exactly one ' . $attribute . ' attribute.' );

    $data = json_decode( html_entity_decode( $match[1], ENT_QUOTES ) );
    return $data->html;
  }

  private function assertNoScript( $html ) {
    $this->assertStringNotContainsStringIgnoringCase( 'onerror', $html );
    $this->assertStringNotContainsStringIgnoringCase( 'onload', $html );
    $this->assertStringNotContainsStringIgnoringCase( '<script', $html );
    $this->assertStringNotContainsStringIgnoringCase( '<iframe', $html );
    $this->assertStringNotContainsStringIgnoringCase( '<svg', $html );
    $this->assertStringNotContainsStringIgnoringCase( 'javascript:', $html );
  }

  public function payloads() {
    $raw = '<img src=x onerror=alert(1)><script>alert(2)</script><iframe src="https://evil.site.com/"></iframe><svg onload=alert(3)></svg><a href="javascript:alert(4)">x</a>';

    return array(
      'raw'                  => array( $raw ),
      'entity encoded'       => array( htmlspecialchars( $raw ) ),
      'base64 marker'        => array( '<!--fv_flowplayer_base64_encoded-->' . base64_encode( $raw ) ),
      'base64 entity inside' => array( '<!--fv_flowplayer_base64_encoded-->' . base64_encode( htmlspecialchars( $raw ) ) ),
    );
  }

  /**
   * Shortcode attributes are written for the_content() which base64 encodes
   * the ad and popup values, see fv_flowplayer_shortfcode_fix_attr().
   */
  private function shortcode_value( $value ) {
    return str_replace( '"', '&quot;', $value );
  }

  /**
   * @dataProvider payloads
   */
  public function testOverlay( $payload ) {
    foreach ( array( 'overlay', 'ad' ) as $attribute ) {
      $output = do_shortcode( '[fvplayer src="https://cdn.site.com/video.mp4" ' . $attribute . '="' . $this->shortcode_value( $payload ) . '"]' );
      $html   = $this->get_data_html( $output, 'data-overlay' );

      $this->assertNoScript( $html );
      $this->assertStringContainsString( 'wpfp_custom_ad_content', $html );
    }
  }

  /**
   * @dataProvider payloads
   */
  public function testPopup( $payload ) {
    $shortcodes = array(
      '[fvplayer src="https://cdn.site.com/video.mp4" popup="' . $this->shortcode_value( $payload ) . '"]',
      '[fvplayer src="https://cdn.site.com/video.mp4" end_actions="popup" end_action_value="' . $this->shortcode_value( $payload ) . '"]',
    );

    foreach ( $shortcodes as $shortcode ) {
      $html = $this->get_data_html( do_shortcode( $shortcode ), 'data-popup' );

      $this->assertNoScript( $html );
      $this->assertStringContainsString( 'wpfp_custom_popup_content', $html );
    }
  }

  /**
   * The Base64 encoding done by the_content must still work.
   */
  public function testTheContentEncoding() {
    $output = apply_filters( 'the_content', '[fvplayer src="https://cdn.site.com/video.mp4" share="no" embed="false" ad="<img src=x onerror=alert(1)>' . addslashes( $this->safe_html ) . '" popup="<img src=x onerror=alert(1)>' . addslashes( $this->safe_html ) . '"]' );

    foreach ( array( 'data-overlay', 'data-popup' ) as $attribute ) {
      $html = $this->get_data_html( $output, $attribute );
      $this->assertNoScript( $html );
      $this->assertStringContainsString( $this->safe_html, $html );
    }
  }

  public function testSafeHtmlIsKept() {
    $output = do_shortcode( '[fvplayer src="https://cdn.site.com/video.mp4" overlay="' . $this->shortcode_value( $this->safe_html ) . '" popup="' . $this->shortcode_value( $this->safe_html ) . '"]' );

    $this->assertStringContainsString( $this->safe_html, $this->get_data_html( $output, 'data-overlay' ) );
    $this->assertStringContainsString( $this->safe_html, $this->get_data_html( $output, 'data-popup' ) );
  }

  /**
   * FV Player can add more tags to wp_kses_allowed_html for the "post"
   * context, these must not apply.
   */
  public function testPlayerKsesFiltersDoNotApply() {
    global $fv_fp;
    add_filter( 'wp_kses_allowed_html', array( $fv_fp, 'wp_kses_permit_scripts' ), 999, 2 );

    $output = do_shortcode( '[fvplayer src="https://cdn.site.com/video.mp4" popup="' . $this->shortcode_value( '<script src="https://evil.site.com/x.js"></script>' . $this->safe_html ) . '"]' );

    remove_filter( 'wp_kses_allowed_html', array( $fv_fp, 'wp_kses_permit_scripts' ), 999 );

    $html = $this->get_data_html( $output, 'data-popup' );
    $this->assertNoScript( $html );
    $this->assertStringContainsString( $this->safe_html, $html );
  }

  /**
   * Popup number refers to the popup made in settings, which is not changed.
   */
  public function testSettingsPopupIsNotSanitized() {
    $output = do_shortcode( '[fvplayer src="https://cdn.site.com/video.mp4" popup="1"]' );

    $this->assertStringContainsString( $this->settings_popup_html, $this->get_data_html( $output, 'data-popup' ) );
  }

  public function testPopupNoStillWorks() {
    $output = do_shortcode( '[fvplayer src="https://cdn.site.com/video.mp4" popup="no"]' );

    $this->assertStringNotContainsString( 'data-popup', $output );
  }

}
