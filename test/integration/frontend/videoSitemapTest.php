<?php

require_once( dirname(__FILE__).'/../fv-player-unittest-case.php');

/**
 * Tests WordPress integration of playlists without any advertisements present
 * in the HTML markup.
 */
final class FV_Player_Video_SitemapTest extends FV_Player_UnitTestCase {

  protected function setUp(): void {
    parent::setUp();

    // Need to use the back-end controller to import the player data
    require_once "../../controller/editor.php";

    // Do not download the player splash to set the post featured image, the sitemap
    // would use it for videos without splash. It also needs network and leaves
    // the downloaded files behind.
    remove_action( 'save_post', 'fv_wp_flowplayer_featured_image', 10000 );

    global $FV_Player_Db;
    $this->import_ids[] = $FV_Player_Db->import_player_data( false, false, json_decode( file_get_contents(dirname(__FILE__).'/player-data.json'), true) );
    $this->import_ids[] = $FV_Player_Db->import_player_data( false, false, json_decode( file_get_contents(dirname(__FILE__).'/player-data-youtube.json'), true) );

    $post_content = <<< HTML
Here is the intro paragraph

[fvplayer src="https://cdn.site.com/video.mp4"]

Some video with embed disabled, it should not be in the sitemap:

[fvplayer src="https://cdn.site.com/video.mp4" embed="false"]

Let's try a YouTube video:

[fvplayer src="https://www.youtube.com/watch?v=Rb0UmrCXxVA"]

Paragraph after first player

[fvplayer id="%first_player_id%"]

Paragraph after second player

[fvplayer src="https://cdn.site.com/video-2.mp4"]

Paragraph after third player, this will not be in sitemap as it's YouTube and embedding is not enabled globally

[fvplayer id="%second_player_id%"]
HTML;

    $post_content = str_replace( '%first_player_id%', $this->import_ids[0], $post_content );
    $post_content = str_replace( '%second_player_id%', $this->import_ids[1], $post_content );

    // create a post with playlist shortcode
    $this->factory->post->create( array(
      'post_title' => 'Video Sitemap Test',
      'post_content' => $post_content
    ) );

  }

  public function testVideoSitemap() {

    ob_start();
    global $FV_Xml_Video_Sitemap;
    $FV_Xml_Video_Sitemap->fv_generate_video_sitemap_do( date('Y'), date('m') );
    $output = ob_get_clean();

    // file_put_contents(dirname(__FILE__).'/video-sitemap.xml', $output);

    $expect = file_get_contents(dirname(__FILE__).'/video-sitemap.xml');

    // Replace the plugin folder name with fv-player
    $plugin_folder_name = basename( dirname( dirname( dirname( dirname( __FILE__ ) ) ) ) );
    $output = str_replace( $plugin_folder_name . '/', 'fv-player/', $output );
    // Also in JSON where / is escaped

    // Fix bad play button image path due to running these tests on server console
    $expect = preg_replace( '~wp-content/plugins/.*?/fv-player/css~', 'wp-content/plugins/fv-player/css', $expect );
    $actual = preg_replace( '~wp-content/plugins/.*?/fv-player/css~', 'wp-content/plugins/fv-player/css', $output );

    $this->assertEquals($this->fix_newlines($expect), $this->fix_newlines($actual) );
  }

  protected function tearDown(): void {
    parent::tearDown();

    // Test suite restores hooks after each test, so add it again if needed
    if ( ! has_action( 'save_post', 'fv_wp_flowplayer_featured_image' ) ) {
      add_action( 'save_post', 'fv_wp_flowplayer_featured_image', 10000 );
    }
  }
}
