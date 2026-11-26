<?php

abstract class FV_Player_Media_Browser {

  public $ajax_action_name = false;
  public $ajax_action_name_add_new_folder = false;
  private $media_uploader_assets_loaded = false;
  private $s3_assets_loaded = false;

  const VIEW_MODE_META_KEY = 'fv_player_media_browser_view';

  /**
   * Nonces of all the media browsers, keyed by the AJAX action, like 'load_vimeo_assets'.
   * Shared by all the media browser objects, so that they can be printed only once.
   */
  private static $nonces = array();

  public function __construct($args) {

    if ( ! defined( 'ABSPATH' ) ) {
      exit;
    }

    // load base JS
    add_action( 'edit_form_after_editor', array($this, 'init_base'), 1 ); // for old WP editor
    add_action( 'enqueue_block_editor_assets', array($this, 'init_base') ); // for Gutenberg
    add_action( 'admin_print_scripts-toplevel_page_fv_player', array($this, 'init_base'), 0 ); // wp-admin -> FV Player
    add_action( 'admin_print_scripts-widgets.php', array($this, 'init_base'), 0 ); // wp-admin -> Widgets

    add_action( 'fvplayer_editor_load', array($this, 'init_base'), 0 ); // Front-end editor

    // TODO: Video encoder class should take care of this
    add_action( 'admin_print_scripts-fv-player_page_fv_player_coconut', array($this, 'init_base'), 0 ); // wp-admin -> FV Player -> Coconut Jobs
    add_action( 'admin_print_scripts-fv-player_page_fv_player_bunny_stream', array($this, 'init_base'), 0 ); // wp-admin -> FV Player -> Bunny Stream Jobs
    add_action( 'fv_player_media_browser_enqueue_base_uploader_css', array( $this, 'include_base_uploader_css' ) );

    if( is_array($args) ) {
      $args = wp_parse_args($args ,array(
        'ajax_action_name' => false,
        'ajax_action_name_add_new_folder' => false,
        )
      );

      $this->ajax_action_name = $args['ajax_action_name'];
      $this->ajax_action_name_add_new_folder = $args['ajax_action_name_add_new_folder'];

    } else {
      // register extending class WP AJAX action
      $this->ajax_action_name = $args;
    }

    $this->register();
  }

  abstract function init();

  // TODO: should be abstract
  public function add_folder_ajax() {}

  // TOTO: should be abstract
  function decode_link_components( $link ) {}

  // TOTO: should be abstract
  function get_custom_domain_url( $link, $bucket, $custom_domain ) {}

  public static function register_shared_hooks() {
    if ( ! has_action( 'wp_ajax_fv_player_media_browser_save_view_mode', array( __CLASS__, 'ajax_save_view_mode' ) ) ) {
      add_action( 'wp_ajax_fv_player_media_browser_save_view_mode', array( __CLASS__, 'ajax_save_view_mode' ) );
    }
  }

  public static function get_view_mode() {
    $user_id = get_current_user_id();
    if ( ! $user_id ) {
      return 'grid';
    }

    $view_mode = get_user_meta( $user_id, self::VIEW_MODE_META_KEY, true );
    return 'list' === $view_mode ? 'list' : 'grid';
  }

  public static function ajax_save_view_mode() {
    if ( ! is_user_logged_in() ) {
      wp_send_json_error( 'You must be logged in to save this preference.', 403 );
    }

    if ( ! isset( $_POST['nonce'] ) || ! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['nonce'] ) ), 'fv_player_media_browser_view_mode' ) ) {
      wp_send_json_error( 'Invalid security token, please reload the page and try again.', 403 );
    }

    $view_mode = isset( $_POST['view_mode'] ) ? sanitize_key( wp_unslash( $_POST['view_mode'] ) ) : '';
    if ( ! in_array( $view_mode, array( 'grid', 'list' ), true ) ) {
      wp_send_json_error( 'Invalid view mode.', 400 );
    }

    update_user_meta( get_current_user_id(), self::VIEW_MODE_META_KEY, $view_mode );

    wp_send_json_success( array( 'view_mode' => $view_mode ) );
  }

  public static function localize_base() {
    // init_base() runs once for each media browser (and editor.php may enqueue the base script too),
    // replace the localized data instead of appending it again
    wp_scripts()->add_data( 'flowplayer-browser-base', 'data', '' );

    wp_localize_script( 'flowplayer-browser-base', 'fv_flowplayer_browser', array(
        'ajaxurl'         => flowplayer::get_plugin_url().'/controller/s3-ajax.php',
        'wp_ajaxurl'      => admin_url( 'admin-ajax.php' ),
        'nonces'          => self::$nonces,
        'view_mode'       => self::get_view_mode(),
        'view_mode_nonce' => is_user_logged_in() ? wp_create_nonce( 'fv_player_media_browser_view_mode' ) : '',
      )
    );
  }

  function init_base() {
    wp_enqueue_media();
    wp_enqueue_script( 'flowplayer-browser-base', flowplayer::get_plugin_url().'/js/media-library-browser-base.js', array('jquery'), filemtime( dirname( __FILE__ ) . '/../js/media-library-browser-base.js' ), true );
    wp_enqueue_style( 'fvwpflowplayer-s3-browser', flowplayer::get_plugin_url().'/css/s3-browser.css', '', filemtime( dirname( __FILE__ ) . '/../css/s3-browser.css' ) );

    /**
     * Older FV Player Pro versions (Vimeo, DigitalOcean Spaces, PeerTube Private browsers)
     * do not send the nonce, so media-library-browser-base.js adds it to their requests.
     */
    if ( is_string( $this->ajax_action_name ) && current_user_can( 'edit_others_posts' ) ) {
      $action = preg_replace( '~^wp_ajax_~', '', $this->ajax_action_name );
      if ( is_string( $action ) ) {
        self::$nonces[ $action ] = wp_create_nonce( $this->ajax_action_name );
      }
    }

    self::localize_base();

    $this->init();
  }

  function init_for_gutenberg_base() {
    add_action( 'admin_footer', array($this, 'init_base'), 1 );
  }

  function register() {
    self::register_shared_hooks();
    add_action( $this->ajax_action_name, array($this, 'ajax_load_assets') );
  }

  /**
   * Only users who can edit others' posts may list the cloud storage configuration and files.
   * Also checks the nonce, which is created for the AJAX action name in init() of each child class.
   *
   * Sends a JSON error and dies if the check fails.
   */
  function check_ajax_permissions() {
    if ( ! current_user_can( 'edit_others_posts' ) ) {
      wp_send_json( array( 'err' => 'You are not allowed to browse the media library.' ), 403 );
    }

    if ( ! isset( $_POST['nonce'] ) || ! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['nonce'] ) ), $this->ajax_action_name ) ) {
      wp_send_json( array( 'err' => 'Invalid security token, please reload the page and try again.' ), 403 );
    }
  }

  /**
   * The entry point for all the media browser listing actions, both wp-admin/admin-ajax.php and controller/s3-ajax.php.
   * Do not call load_assets() or get_formatted_assets_data() directly, so that the permission check cannot be skipped.
   */
  function ajax_load_assets() {
    $this->check_ajax_permissions();

    $this->load_assets();
  }

  function include_aws_sdk() {
    if ( ! class_exists( 'Aws\S3\S3Client' ) ) {
      if ( file_exists( dirname( __FILE__ ) . "/../vendor/autoload.php" ) ) {

        // Setup a custom handler for (fatal) errors that might be thrown by the AWS SDK.
        set_error_handler(
          function( $errno, $errstr ) {
            throw new Exception( $errstr );
          },
          E_USER_ERROR
        );
  
        // Avoid any output from the AWS SDK autoloading.
        ob_start();
        try {
          require_once( dirname( __FILE__ ) . "/../vendor/autoload.php" );

        } catch ( Exception $e ) {
          // Throw away any output from the AWS SDK autoloading.
          if ( ob_get_level() ) {
            ob_end_clean();
          }

          // The composer might want to send HTTP 500, so we send HTTP 200 instead to be able to handle it in JavaScript.
          http_response_code( 200 );

          // Send the error message to the JavaScript.
          wp_send_json( array( 'err' => $e->getMessage() ) );
          exit;

        } finally {
          // Throw away any output from the AWS SDK autoloading.
          if ( ob_get_level() ) {
            ob_end_clean();
          }

          // Restore the original PHP error handler.
          restore_error_handler();
        }

      } else {
        wp_send_json( array( 'err' => 'AWS SDK not found. please make sure you run <code>composer install --no-dev</code> in FV Player plugin folder or install plugin from WordPress.org.' ) );
        exit;
      }
    }
  }

  function include_base_uploader_css() {
    wp_enqueue_style( 'fv-player-s3-uploader-css', flowplayer::get_plugin_url() . '/css/s3-uploader.css', array(), filemtime( dirname(__FILE__).'/../css/s3-uploader.css' ) );
  }

  function include_media_uploader_assets() {
    if ( $this->media_uploader_assets_loaded ) {
      return;
    }

    wp_enqueue_script(
      'fv-player-media-uploader-base',
      flowplayer::get_plugin_url() . '/js/media-uploader-base.js',
      array( 'jquery' ),
      filemtime( dirname( __FILE__ ) . '/../js/media-uploader-base.js' )
    );

    $this->include_base_uploader_css();

    $this->media_uploader_assets_loaded = true;
  }

  function include_s3_upload_assets() {
    if ( $this->s3_assets_loaded ) {
      return;
    }

    $this->include_media_uploader_assets();

    wp_enqueue_script( 'fv-player-s3-uploader', flowplayer::get_plugin_url().'/js/s3upload.js', array( 'flowplayer-browser-base' ), filemtime( dirname( __FILE__ ) . '/../js/s3upload.js' ) );
    wp_enqueue_script( 'fv-player-s3-uploader-base', flowplayer::get_plugin_url().'/js/s3-upload-base.js', array( 'flowplayer-browser-base', 'fv-player-media-uploader-base', 'fv-player-s3-uploader' ), filemtime( dirname( __FILE__ ) . '/../js/s3-upload-base.js' ) );
    wp_localize_script( 'fv-player-s3-uploader', 'fv_player_s3_uploader', array(
        'validate_file_nonce' => wp_create_nonce( 'fv_flowplayer_validate_file' ),
      )
    );

    $this->s3_assets_loaded = true;
  }

  function get_formatted_assets_data() {
    return json_decode('{"items":{"name":"Home","type":"folder","path":"Home\/","items":[{"name":"01 The Beginning.mp3","size":2117536,"type":"file","path":"Home\/01 The Beginning.mp3","link":"http:\/\/sjdua7x04ygyx.cloudfront.net\/01%20The%20Beginning.mp3"},{"name":"Fender_Bass_Guitar_Patent.jpg","size":495756,"type":"file","path":"Home\/Fender_Bass_Guitar_Patent.jpg","link":"http:\/\/sjdua7x04ygyx.cloudfront.net\/Fender_Bass_Guitar_Patent.jpg"}]}}', true);
  }

  function get_output() {
    if( !isset($_POST['nonce']) || !wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['nonce'] ) ), $this->ajax_action_name ) ) {
      return array(
        'items' => array(),
        'name' => '/',
        'path' => '/',
        'type' => 'folder',
        'err' => 'Invalid nonce'
      );
    }

    $output = array(
      'name' => 'Home',
      'type' => 'folder',
      'path' => !empty($_POST['path']) ? sanitize_text_field( $_POST['path'] ) : 'Home/',
      'items' => array()
    );

    return $output;
  }

  function get_metadata( $s3Client, $bucket ) {
    if( !isset($_POST['nonce']) || !wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['nonce'] ) ), $this->ajax_action_name ) ) {
      return array(
        'items' => array(),
        'name' => '/',
        'path' => '/',
        'type' => 'folder',
        'err' => 'Invalid nonce'
      );
    }

    $args = array(
      'Bucket' => $bucket,
      'Delimiter' => '/',
    );

    $request_path = !empty($_POST['path']) ? str_replace( 'Home/', '', sanitize_text_field( $_POST['path'] ) ) : false;

    if( $request_path ) {
      $args['Prefix'] = $request_path;
    }

    $paged = $s3Client->getPaginator('ListObjects',$args);

    $date_format = get_option( 'date_format' );

    return array( $request_path, $paged, $date_format );
  }

  function get_output_items( $output, $s3Client, $request_path, $paged, $date_format, $bucket, $sum_up = NULL, $custom_domain = NULL ) {
    foreach( $paged AS $res ) {

      $folders = !empty($res['CommonPrefixes']) ? $res['CommonPrefixes'] : array();
      $files = $res->get('Contents');
      if( !$files ) $files = array();

      $objects = array_merge( $folders, $files );

      foreach ( $objects as $object ) {
        if ( ! isset( $objectarray ) ) {
          $objectarray = array();
        }

        $item = array();

        $path = ! empty( $object['Prefix'] ) ? $object['Prefix'] : $object['Key'];

        if( isset($sum_up) && !empty($object['Key']) && preg_match( '~\.ts$~', $object['Key'] ) ) {
          if( empty($sum_up['ts']) ) $sum_up['ts'] = 0;
          $sum_up['ts']++;
          continue;
        }

        $item['path'] = 'Home/' . $path;

        if( $request_path ) {
          if( $request_path == $path ) continue; // sometimes the current folder is present in the response, weird

          $item['name'] = str_replace( $request_path, '', $path );
        } else {
          $item['name'] = $path;
        }

        if( !empty($object['Size']) ) {
          $item['type'] = 'file';
          $item['size'] = $object['Size'];
          $item['modified'] = gmdate($date_format, strtotime($object['LastModified']));

          if( isset($object['LastModified']) ) {
            $item['LastModified'] = $object['LastModified'];
          }

          $link = (string) $s3Client->getObjectUrl( $bucket, $path );

          $link = $this->decode_link_components( $link );

          // replace link with CloudFront URL, if we have one
          if( !empty($custom_domain) ) {
            $link = $this->get_custom_domain_url($link ,$bucket, $custom_domain);
          }

          $item['link'] = $link;

          if (preg_match('/\.(jpg|jpeg|png|gif)$/i', $item['name'])) {
            $item['splash'] = htmlspecialchars( apply_filters('fv_flowplayer_splash', $link ) );
          }
        } else {
          $item['type'] = 'folder';
          $item['items'] = array();
        }

        $output['items'][] = $item;

        if (strtolower(substr($item['name'], strrpos($item['name'], '.') + 1)) === 'ts') {
          continue;
        }

      }
    }

    return array( $output, $sum_up );
  }

  function load_assets() {
    $json_final = $this->get_formatted_assets_data();

    wp_send_json( $json_final );
    wp_die();
  }

}

if ( function_exists( 'add_action' ) ) {
  FV_Player_Media_Browser::register_shared_hooks();
}
