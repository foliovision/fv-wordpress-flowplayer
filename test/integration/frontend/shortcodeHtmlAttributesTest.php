<?php

require_once( dirname(__FILE__).'/../fv-player-unittest-case.php');

/**
 * The error="" and admin_warning="" shortcode attributes are output as HTML.
 *
 * Before WordPress 7.1.5 shortcode attribute values are decoded with
 * stripcslashes(), so "\x3c" and "\x3e" become "<" and ">" only after kses has
 * approved the comment or post. The player must sanitize these values on output.
 *
 * Since WordPress 7.1.5 these become "&lt;" and "&gt;", so the HTML is shown as
 * text. So we check that no HTML tag has the onerror attribute, as the text
 * can still contain "onerror".
 *
 * For shortcodes in comments see untrustedShortcodeAttributesTest.php
 */
final class FV_Player_ShortcodeHtmlAttributesTest extends FV_Player_UnitTestCase {

  private $error_payload = '[flowplayer src="https://cdn.site.com/video.mp4" error="\x3cimg src=/fvpoc404 onerror=window.__fvpoc=Date.now();//\x3e"]';

  private $admin_warning_payload = '[flowplayer src="https://cdn.site.com/video.mp4" admin_warning="\x3cimg src=/fvpoc404b onerror=window.__fvpocaw=Date.now();//\x3e"]';

  private function get_error_message_html( $output ) {
    $this->assertSame( 1, preg_match( '~<div class="fp-message fp-shown">(.*?)</div>~s', $output, $match ), 'Error message not found in: ' . $output );
    return $match[1];
  }

  public function testErrorAttributeIsSanitized() {
    $output = do_shortcode( $this->error_payload );

    $message = $this->get_error_message_html( $output );
    $this->assertDoesNotMatchRegularExpression( '~<[^>]*\bonerror~i', $message );

    // The only other place where the error is used is the data-error attribute which is escaped
    $this->assertStringNotContainsString( '<img src=/fvpoc404', $output );
    $this->assertStringContainsString( 'data-error="&lt;img src=/fvpoc404 onerror=', $output );
  }

  public function testErrorAttributeKeepsSafeHtml() {
    // Since WordPress 7.1.5 the HTML cannot be put in with "\x3c", so it's written as it is
    $output = do_shortcode( '[fvplayer src="https://cdn.site.com/video.mp4" error="Please <a href=\'https://example.com/login\'>log in</a> to watch."]' );

    $message = $this->get_error_message_html( $output );
    $this->assertStringContainsString( 'https://example.com/login', $message );
    $this->assertStringContainsString( '>log in</a> to watch.', $message );
  }

  public function testAdminWarningAttributeIsSanitized() {
    $output = do_shortcode( $this->admin_warning_payload );

    $this->assertDoesNotMatchRegularExpression( '~<[^>]*\bonerror~i', $output );
  }

  public function testAdminWarningAttributeKeepsSafeHtml() {
    // Like the OptimizePress shortcode conversion in controller/shortcodes.php
    $output = do_shortcode( '[fvplayer src="https://cdn.site.com/video.mp4" admin_warning="Admin note: Please visit the <a href=\'https://example.com/settings\'>settings</a>."]' );

    $this->assertStringContainsString( 'https://example.com/settings', $output );
    $this->assertStringContainsString( '>settings</a>.', $output );
  }

}
