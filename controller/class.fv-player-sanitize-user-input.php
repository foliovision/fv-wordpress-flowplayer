<?php

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class FV_Player_Sanitize_User_Input {

	/**
	 * Singleton instance.
	 *
	 * @var FV_Player_Sanitize_User_Input
	 */
	private static $instance;

	/**
	 * Untrusted content filter runs in progress, innermost last. Each entry is
	 * the list of attributes allowed on top of get_untrusted_shortcode_attributes()
	 * for that content.
	 *
	 * @var array[]
	 */
	private $untrusted_content_stack = array();

	public static function get_instance() {
		if ( ! self::$instance ) {
			self::$instance = new FV_Player_Sanitize_User_Input();
		}
		return self::$instance;
	}

	private function __construct() {
		/*
		 * Comments, bbPress topics and replies and BuddyPress activity are untrusted
		 * input. Mark the whole filter run so that flowplayer_content_handle() can
		 * restrict the shortcode attributes, no matter who runs do_shortcode() on it.
		 *
		 * Comments and bbPress topics and replies by Editor or above can also use
		 * the id attribute.
		 */
		add_filter( 'comment_text', array( $this, 'untrusted_comment_content_start' ), PHP_INT_MIN, 2 );
		add_filter( 'bp_get_activity_content_body', array( $this, 'untrusted_content_start' ), PHP_INT_MIN );
		add_filter( 'bbp_get_topic_content', array( $this, 'untrusted_post_content_start' ), PHP_INT_MIN, 2 );
		add_filter( 'bbp_get_reply_content', array( $this, 'untrusted_post_content_start' ), PHP_INT_MIN, 2 );

		add_filter( 'comment_text', array( $this, 'untrusted_content_end' ), PHP_INT_MAX );
		add_filter( 'bp_get_activity_content_body', array( $this, 'untrusted_content_end' ), PHP_INT_MAX );
		add_filter( 'bbp_get_topic_content', array( $this, 'untrusted_content_end' ), PHP_INT_MAX );
		add_filter( 'bbp_get_reply_content', array( $this, 'untrusted_content_end' ), PHP_INT_MAX );
	}

	/**
	 * Untrusted content processing is starting. FV Player shortcodes in it can
	 * only use the attributes given by get_untrusted_shortcode_attributes(),
	 * see flowplayer_content_handle().
	 *
	 * Uses a stack as these filters can nest, like comment_text being used in a
	 * shortcode in post content.
	 *
	 * The author is not known here, like for BuddyPress activity.
	 *
	 * @param string $content The content, returned unchanged.
	 * @return string
	 */
	public function untrusted_content_start( $content ) {
		return $this->untrusted_content_start_for_user( $content, 0 );
	}

	/**
	 * Comment processing is starting, see untrusted_content_start().
	 *
	 * Uses the user ID of the comment, which WordPress only sets for logged in
	 * commenters. So a guest using the name or email of an Editor gets nothing
	 * extra. Without the comment object the author is not known.
	 *
	 * @param string          $content The content, returned unchanged.
	 * @param WP_Comment|null $comment The comment, as passed by comment_text.
	 * @return string
	 */
	public function untrusted_comment_content_start( $content, $comment = null ) {
		$user_id = 0;
		if ( $comment instanceof WP_Comment ) {
			$user_id = $comment->user_id;
		}

		return $this->untrusted_content_start_for_user( $content, $user_id );
	}

	/**
	 * bbPress topic or reply processing is starting, see untrusted_content_start().
	 *
	 * @param string $content The content, returned unchanged.
	 * @param int    $post_id The topic or reply ID, as passed by bbPress.
	 * @return string
	 */
	public function untrusted_post_content_start( $content, $post_id = 0 ) {
		$user_id = 0;

		// Anonymous bbPress topics and replies have no author
		$post_id = absint( $post_id );
		if ( $post_id ) {
			$user_id = get_post_field( 'post_author', $post_id );
		}

		return $this->untrusted_content_start_for_user( $content, $user_id );
	}

	/**
	 * If the author is Editor or above, the FV Player shortcodes in the content
	 * can also use the id attribute, to show the players from the database. Such
	 * users can already put these players into posts.
	 *
	 * @param string $content The content, returned unchanged.
	 * @param int    $user_id The content author, 0 if not known.
	 * @return string
	 */
	private function untrusted_content_start_for_user( $content, $user_id ) {
		$extra_attributes = array();

		$user_id = absint( $user_id );
		if ( $user_id && user_can( $user_id, 'edit_others_posts' ) ) {
			$extra_attributes[] = 'id';
		}

		$this->untrusted_content_stack[] = $extra_attributes;
		return $content;
	}

	/**
	 * Untrusted content processing is over.
	 *
	 * @param string $content The content, returned unchanged.
	 * @return string
	 */
	public function untrusted_content_end( $content ) {
		array_pop( $this->untrusted_content_stack );
		return $content;
	}

	/**
	 * Attributes allowed on top of get_untrusted_shortcode_attributes() for the
	 * untrusted content being processed.
	 *
	 * With nested untrusted content only the attributes allowed by all of the
	 * levels are given.
	 *
	 * @return array The attribute names.
	 */
	public function get_untrusted_content_extra_attributes() {
		if ( empty( $this->untrusted_content_stack ) ) {
			return array();
		}

		if ( 1 === count( $this->untrusted_content_stack ) ) {
			return $this->untrusted_content_stack[0];
		}

		return array_values( call_user_func_array( 'array_intersect', $this->untrusted_content_stack ) );
	}


	/**
 * Shortcode attributes which can be used by untrusted users, like in comments
 * or in the post and profile videos.
 *
 * These are escaped on output.
 *
 * @param array $extra_attributes Attributes to allow on top of the basic ones.
 * @return array The attribute names.
 */
public function get_untrusted_shortcode_attributes( $extra_attributes = array() ) {
  return array_merge( array( 'src', 'splash', 'caption', 'title' ), $extra_attributes );
}

/**
 * Are we processing untrusted content, like comments?
 *
 * @return bool
 */
public function is_untrusted_content() {
  return ! empty( $this->untrusted_content_stack );
}

/**
 * Restrict the attributes of FV Player shortcodes in untrusted text, like the
 * post and profile videos. Their shortcodes can be shown with just
 * do_shortcode(), so the text itself must be safe.
 *
 * The attributes are parsed with shortcode_parse_atts(), just like
 * do_shortcode() does, only the allowed ones are kept and the shortcode is
 * written again. So no matter how an attribute is written, it cannot get
 * through. This also removes the positional (unnamed) attributes and the
 * shortcode content, which FV Player does not use.
 *
 * @param string $text             Text with FV Player shortcodes.
 * @param array  $extra_attributes Attributes to allow on top of the basic ones,
 *                                 see get_untrusted_shortcode_attributes().
 * @return string The text with the FV Player shortcodes restricted.
 */
public function sanitize_untrusted_shortcodes( $text, $extra_attributes = array() ) {
  if ( ! is_string( $text ) || ( false === stripos( $text, '[fvplayer' ) && false === stripos( $text, '[flowplayer' ) ) ) {
    return $text;
  }

  if ( ! preg_match_all( '/' . get_shortcode_regex( array( 'fvplayer', 'flowplayer' ) ) . '/', $text, $matches, PREG_SET_ORDER ) ) {
    return $text;
  }

  $replacements = array();
  foreach ( $matches as $match ) {
    $replacements[ $match[0] ] = $this->sanitize_untrusted_shortcodes_worker( $match, $extra_attributes );
  }

  // strtr() replaces the longest match first and never replaces the replaced
  // text again, so [fvplayer] cannot change the inside of an escaped
  // [[fvplayer]] which is the same otherwise
  return strtr( $text, $replacements );
}

/**
 * Restrict the attributes of a single FV Player shortcode, see sanitize_untrusted_shortcodes().
 *
 * @param array $match            Shortcode match of get_shortcode_regex().
 * @param array $extra_attributes Attributes to allow on top of the basic ones.
 * @return string The shortcode with only the allowed attributes.
 */
private function sanitize_untrusted_shortcodes_worker( $match, $extra_attributes = array() ) {
  // Escaped shortcode like [[fvplayer]] is not run by do_shortcode(), keep it
  if ( '[' === $match[1] && ']' === $match[6] ) {
    return $match[0];
  }

  $atts = array_intersect_key(
    (array) shortcode_parse_atts( $match[3] ),
    array_flip( $this->get_untrusted_shortcode_attributes( $extra_attributes ) )
  );

  $shortcode = '[' . $match[2];
  foreach ( $atts as $name => $value ) {
    $shortcode .= ' ' . $name . '="' . $this->shortcode_attribute_encode( $value ) . '"';
  }

  return $shortcode . ']';
}

/**
 * Encode shortcode attribute value to be put in double quotes.
 *
 * shortcode_parse_atts() decodes the value with stripcslashes(), so the
 * backslash and square brackets give back exactly the same value. Square
 * brackets would break the shortcode.
 *
 * Quotes would break the shortcode too and < and > are encoded to not put HTML
 * tags into the stored text. These use HTML entities as since WordPress 7.1.5
 * shortcode_parse_atts() turns \x22, \x3c and \x3e into &quot;, &lt; and &gt;
 * anyway. Older WordPress keeps the entities as they are, so the stored text
 * and the value FV Player gets are the same with any WordPress version.
 *
 * @param string $value The attribute value.
 * @return string The encoded value.
 */
public function shortcode_attribute_encode( $value ) {
  return str_replace(
    array( '\\', '"', '[', ']', '<', '>' ),
    array( '\\\\', '&quot;', '\x5b', '\x5d', '&lt;', '&gt;' ),
    $value
  );
}

}

function FV_Player_Sanitize_User_Input() {
	return FV_Player_Sanitize_User_Input::get_instance();
}

FV_Player_Sanitize_User_Input();