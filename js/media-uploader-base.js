/*exported fv_flowplayer_init_media_uploader*/

/**
 * Cross-tab upload coordinator shared by all uploader instances in this tab.
 *
 * Uses the Web Locks API (crash-proof automatic release on tab close/crash) plus
 * BroadcastChannel for instant live status sync across same-origin tabs, with a
 * localStorage heartbeat fallback for non-HTTPS environments without navigator.locks.
 */
var fv_player_upload_tab_lock = ( function() {
  var LOCK_NAME = 'fv_player_media_upload';
  var CHANNEL_NAME = 'fv_player_upload_sync';
  var STORAGE_KEY = 'fv_player_media_upload_lock';
  var HEARTBEAT_MS = 5000;
  var STALE_MS = 15000;

  var tabId = Date.now().toString( 36 ) + '-' + Math.random().toString( 36 ).slice( 2, 10 );
  var hasWebLocks = typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function';
  var channel = null;
  var localUploading = false;
  var localInfo = null;
  var remoteInfo = null;
  var releaseLockFn = null;
  var watchingRelease = false;
  var heartbeatTimer = null;
  var staleTimer = null;
  var listeners = [];

  if ( typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function' ) {
    try {
      channel = new window.BroadcastChannel( CHANNEL_NAME );
    } catch ( e ) {
      channel = null;
    }
  }

  function postChannel( msg ) {
    if ( channel ) {
      try {
        channel.postMessage( msg );
      } catch ( e ) {}
    }
  }

  function writeStorage( info ) {
    try {
      if ( info ) {
        window.localStorage.setItem( STORAGE_KEY, JSON.stringify( {
          tabId: tabId,
          current: info.current || 1,
          total: info.total || 1,
          ts: Date.now()
        } ) );
      } else {
        var raw = window.localStorage.getItem( STORAGE_KEY );
        if ( raw ) {
          var parsed = JSON.parse( raw );
          if ( parsed && parsed.tabId === tabId ) {
            window.localStorage.removeItem( STORAGE_KEY );
          }
        }
      }
    } catch ( e ) {}
  }

  function readStorageRemote() {
    try {
      var raw = window.localStorage.getItem( STORAGE_KEY );
      if ( ! raw ) {
        return null;
      }
      var parsed = JSON.parse( raw );
      if ( ! parsed || parsed.tabId === tabId ) {
        return null;
      }
      if ( typeof parsed.ts === 'number' && ( Date.now() - parsed.ts ) > STALE_MS ) {
        return null;
      }
      return {
        tabId: parsed.tabId,
        current: parsed.current || 1,
        total: parsed.total || 1,
        ts: parsed.ts || Date.now()
      };
    } catch ( e ) {
      return null;
    }
  }

  function notify() {
    var snapshot = remoteInfo ? {
      tabId: remoteInfo.tabId,
      current: remoteInfo.current || 1,
      total: remoteInfo.total || 1
    } : null;
    for ( var i = 0; i < listeners.length; i++ ) {
      try {
        listeners[ i ]( snapshot );
      } catch ( e ) {}
    }
  }

  function scheduleStaleCheck() {
    if ( hasWebLocks ) {
      return;
    }
    if ( staleTimer ) {
      clearTimeout( staleTimer );
      staleTimer = null;
    }
    if ( remoteInfo ) {
      staleTimer = setTimeout( function() {
        staleTimer = null;
        if ( ! localUploading ) {
          setRemoteInfo( readStorageRemote() );
        }
      }, STALE_MS + 500 );
    }
  }

  function watchWebLockRelease() {
    if ( ! hasWebLocks || watchingRelease || localUploading ) {
      return;
    }
    watchingRelease = true;
    navigator.locks.request( LOCK_NAME, { mode: 'shared' }, function() {
      watchingRelease = false;
      if ( ! localUploading && remoteInfo ) {
        setRemoteInfo( null );
      }
    } ).catch( function() {
      watchingRelease = false;
    } );
  }

  function setRemoteInfo( next ) {
    var changed = ( ! remoteInfo && !! next )
      || ( !! remoteInfo && ! next )
      || ( remoteInfo && next && ( remoteInfo.tabId !== next.tabId || remoteInfo.current !== next.current || remoteInfo.total !== next.total ) );

    remoteInfo = next;
    if ( remoteInfo ) {
      watchWebLockRelease();
      scheduleStaleCheck();
    } else if ( staleTimer ) {
      clearTimeout( staleTimer );
      staleTimer = null;
    }

    if ( changed ) {
      notify();
    }
  }

  function checkWebLocks() {
    if ( ! hasWebLocks || typeof navigator.locks.query !== 'function' || localUploading ) {
      return;
    }
    navigator.locks.query().then( function( state ) {
      if ( localUploading ) {
        return;
      }
      var held = state && state.held ? state.held : [];
      var isHeld = false;
      for ( var i = 0; i < held.length; i++ ) {
        if ( held[ i ].name === LOCK_NAME && held[ i ].mode === 'exclusive' ) {
          isHeld = true;
          break;
        }
      }
      if ( isHeld ) {
        if ( ! remoteInfo ) {
          setRemoteInfo( { tabId: 'remote', current: 1, total: 1 } );
        } else {
          watchWebLockRelease();
        }
      } else if ( remoteInfo ) {
        setRemoteInfo( null );
      }
    } ).catch( function() {} );
  }

  if ( channel ) {
    channel.onmessage = function( event ) {
      var msg = event && event.data;
      if ( ! msg || msg.tabId === tabId ) {
        return;
      }
      if ( msg.type === 'ping' ) {
        if ( localUploading && localInfo ) {
          postChannel( {
            type: 'status',
            active: true,
            tabId: tabId,
            current: localInfo.current,
            total: localInfo.total
          } );
        }
      } else if ( msg.type === 'status' ) {
        if ( msg.active ) {
          setRemoteInfo( {
            tabId: msg.tabId,
            current: msg.current || 1,
            total: msg.total || 1
          } );
        } else if ( ! remoteInfo || remoteInfo.tabId === msg.tabId || remoteInfo.tabId === 'remote' ) {
          setRemoteInfo( null );
        }
      }
    };
  }

  if ( ! hasWebLocks && typeof window !== 'undefined' ) {
    window.addEventListener( 'storage', function( event ) {
      if ( event.key !== STORAGE_KEY || localUploading ) {
        return;
      }
      setRemoteInfo( readStorageRemote() );
    } );
  }

  if ( typeof window !== 'undefined' ) {
    window.addEventListener( 'pagehide', function() {
      if ( localUploading ) {
        postChannel( { type: 'status', active: false, tabId: tabId } );
        if ( ! hasWebLocks ) {
          writeStorage( null );
        }
      }
    } );
  }

  function refresh() {
    if ( localUploading ) {
      return;
    }
    postChannel( { type: 'ping', tabId: tabId } );
    if ( hasWebLocks ) {
      checkWebLocks();
    } else {
      setRemoteInfo( readStorageRemote() );
    }
  }

  function acquire( info, onConflict ) {
    localUploading = true;
    localInfo = {
      current: ( info && info.current ) || 1,
      total: ( info && info.total ) || 1
    };

    if ( hasWebLocks && ! releaseLockFn ) {
      navigator.locks.request( LOCK_NAME, { ifAvailable: true }, function( lock ) {
        if ( ! lock ) {
          localUploading = false;
          localInfo = null;
          refresh();
          if ( typeof onConflict === 'function' ) {
            onConflict();
          }
          return;
        }

        if ( ! localUploading ) {
          return;
        }

        postChannel( {
          type: 'status',
          active: true,
          tabId: tabId,
          current: localInfo ? localInfo.current : 1,
          total: localInfo ? localInfo.total : 1
        } );

        return new Promise( function( resolve ) {
          if ( ! localUploading ) {
            resolve();
          } else {
            releaseLockFn = resolve;
          }
        } );
      } ).catch( function() {} );
    } else {
      postChannel( {
        type: 'status',
        active: true,
        tabId: tabId,
        current: localInfo.current,
        total: localInfo.total
      } );

      if ( ! hasWebLocks ) {
        writeStorage( localInfo );
        if ( heartbeatTimer ) {
          clearInterval( heartbeatTimer );
        }
        heartbeatTimer = setInterval( function() {
          if ( localUploading && localInfo ) {
            writeStorage( localInfo );
          }
        }, HEARTBEAT_MS );
      }
    }
  }

  function updateStatus( info ) {
    if ( ! localUploading ) {
      return;
    }
    var nextCurrent = ( info && info.current ) || 1;
    var nextTotal = ( info && info.total ) || 1;
    if ( localInfo && localInfo.current === nextCurrent && localInfo.total === nextTotal ) {
      return;
    }
    localInfo = { current: nextCurrent, total: nextTotal };
    postChannel( {
      type: 'status',
      active: true,
      tabId: tabId,
      current: nextCurrent,
      total: nextTotal
    } );
    if ( ! hasWebLocks ) {
      writeStorage( localInfo );
    }
  }

  function release() {
    if ( ! localUploading ) {
      return;
    }
    localUploading = false;
    localInfo = null;

    if ( heartbeatTimer ) {
      clearInterval( heartbeatTimer );
      heartbeatTimer = null;
    }
    if ( ! hasWebLocks ) {
      writeStorage( null );
    }

    postChannel( { type: 'status', active: false, tabId: tabId } );

    if ( releaseLockFn ) {
      var resolve = releaseLockFn;
      releaseLockFn = null;
      resolve();
    }
  }

  function subscribe( fn ) {
    if ( typeof fn === 'function' && listeners.indexOf( fn ) === -1 ) {
      listeners.push( fn );
    }
  }

  refresh();

  return {
    isLockedByOtherTab: function() {
      if ( localUploading ) {
        return false;
      }
      if ( ! hasWebLocks && ! remoteInfo ) {
        var stored = readStorageRemote();
        if ( stored ) {
          setRemoteInfo( stored );
        }
      }
      return !! remoteInfo;
    },
    getRemoteInfo: function() {
      return remoteInfo;
    },
    acquire: acquire,
    updateStatus: updateStatus,
    release: release,
    refresh: refresh,
    subscribe: subscribe
  };
} )();

/**
 * Shared Media Uploader base for FV Player (S3/Coconut, Bunny Stream, etc.).
 *
 * Separates UI mounting, upload queue & job lifecycle, validation, and transport so
 * each storage or encoder integration only needs to supply its transport adapter.
 */
function fv_flowplayer_init_media_uploader( options ) {
  options = options || {};

  var
    $ = jQuery,
    $uploadDiv = $(),
    $uploadButton = $(),
    $uploadInput = $(),
    $cancelButton = $(),
    $progressDiv = $(),
    $progressBar = $(),
    $progressBarNumber = $(),
    $progressBarDiv = $(),
    $overlay = $(),
    $overlayCard = $(),
    $overlayTitle = $(),
    $overlayFolder = $(),
    $overlayItems = $(),
    $overlayCancel = $(),
    $overlayClose = $(),
    jobs = [],
    activeValidationJob = null,
    activeUploadJob = null,
    activeJobCount = 0,
    showingRemoteLockNotice = false,
    currentJob = null,
    nextJobId = 1,
    isMultiple = typeof options.multiple === 'boolean'
      ? options.multiple
      : ( ! options.container && ! options.wizard_callback ),
    debug_prefix = options.debug_prefix || 'FV Player Media Uploader',
    class_prefix = options.class_prefix || '',
    accept_types = typeof options.accept === 'string'
      ? options.accept
      : '.mp4,.mov,.web,.flv,.avi,.vmw,.avchd,.swf,.mkv,.webm.,mpeg,.mpg',
    wizard_callback = typeof options.wizard_callback === 'function' ? options.wizard_callback : false,
    preflight_check = typeof options.preflight_check === 'function' ? options.preflight_check : false,
    validate_file = typeof options.validate_file === 'function' ? options.validate_file : false,
    create_transport = typeof options.create_transport === 'function' ? options.create_transport : false,
    capture_context = typeof options.capture_context === 'function' ? options.capture_context : false,
    file_select_input_name = options.file_select_input_name || '',
    file_select_input_class = options.file_select_input_class || '',
    upload_start_callback = typeof options.upload_start_callback === 'function' ? options.upload_start_callback : function() {},
    upload_success_message = options.upload_success_message || 'Upload successful',
    upload_success_callback = typeof options.upload_success_callback === 'function' ? options.upload_success_callback : false,
    upload_error_callback = typeof options.upload_error_callback === 'function' ? options.upload_error_callback : function() {};

  function debug_log() {
    var args = [ debug_prefix ].concat( Array.prototype.slice.call( arguments ) );
    console.log.apply( console, args );
  }

  function joinClasses( classes ) {
    return classes.filter( function( cls ) {
      return typeof cls === 'string' && cls.length > 0;
    } ).join( ' ' );
  }

  function prefixClass( suffix ) {
    return class_prefix ? class_prefix + '-' + suffix : '';
  }

  function getReadableFileSizeString( fileSizeInBytes ) {
    var i = -1;
    var byteUnits = [ ' KB', ' MB', ' GB', ' TB', ' PB', ' EB', ' ZB', ' YB' ];
    do {
      fileSizeInBytes = fileSizeInBytes / 1024;
      i++;
    } while ( fileSizeInBytes > 1024 );

    return Math.max( fileSizeInBytes, 0.1 ).toFixed( 1 ) + byteUnits[ i ];
  }

  function formatOverlayBaseTitle() {
    if ( options.upload_title ) {
      return options.upload_title;
    }
    if ( options.upload_button_text ) {
      return String( options.upload_button_text ).replace( /^Upload\b/i, 'Uploading' );
    }
    return 'Uploading video';
  }

  function formatFolderBadge( folder ) {
    if ( ! folder || folder === 'Home/' || folder === 'Home' ) {
      return '';
    }
    return String( folder ).replace( /^Home\//, '' ).replace( /\/+$/, '' );
  }

  function hasOverlay() {
    return ! options.container && $overlay && $overlay.length > 0;
  }

  function isJobActive( job ) {
    return ! job.isFinished();
  }

  function hasAnyActiveJobs() {
    for ( var i = 0; i < jobs.length; i++ ) {
      if ( isJobActive( jobs[ i ] ) ) {
        return true;
      }
    }
    return false;
  }

  function setOverlayOpen( open ) {
    if ( ! $overlay || ! $overlay.length ) {
      return;
    }

    var $host = $overlay.parent();

    if ( open ) {
      if ( $host.length ) {
        $host.children().not( $overlay ).each( function() {
          this.inert = true;
          this.setAttribute( 'data-fv-upload-inert', '1' );
        } );
      }
      $overlay.addClass( 'is-open' );
    } else {
      $overlay.removeClass( 'is-open' );
      $overlayCard.removeClass( 'is-dragover' );
      if ( $host.length ) {
        $host.children( '[data-fv-upload-inert]' ).each( function() {
          this.inert = false;
          this.removeAttribute( 'data-fv-upload-inert' );
        } );
      }
    }
  }

  function computeBatchStats() {
    var stats = {
      totalCount: 0,
      activeCount: 0,
      completedCount: 0,
      errorCount: 0
    };

    for ( var i = 0; i < jobs.length; i++ ) {
      var status = jobs[ i ].status;
      if ( status === 'cancelled' ) {
        continue;
      }

      stats.totalCount++;
      if ( status === 'error' ) {
        stats.errorCount++;
      } else if ( status === 'completed' ) {
        stats.completedCount++;
      } else {
        stats.activeCount++;
      }
    }

    return stats;
  }

  function getJobStatusText( job ) {
    if ( job.status === 'queued' ) {
      return 'Queued';
    }
    if ( job.status === 'validating' ) {
      return 'Checking file...';
    }
    if ( job.status === 'ready' ) {
      return 'Ready to upload';
    }
    if ( job.status === 'preparing' ) {
      return 'Preparing upload...';
    }
    if ( job.status === 'uploading' ) {
      var percent = job.total > 0 ? Math.min( 100, parseInt( job.loaded / job.total * 100, 10 ) ) : 0;
      var text = 'Uploading... ' + percent + '% · '
        + getReadableFileSizeString( job.loaded ) + ' / ' + getReadableFileSizeString( job.total );
      if ( typeof job.speed === 'number' && ! isNaN( job.speed ) && job.speed > 0 ) {
        text += ' (' + getReadableFileSizeString( job.speed ) + '/s)';
      }
      return text;
    }
    if ( job.status === 'processing' ) {
      return job.statusMessage || upload_success_message;
    }
    if ( job.status === 'completed' ) {
      return job.statusMessage || 'Uploaded';
    }
    if ( job.status === 'cancelled' ) {
      return 'Cancelled';
    }
    if ( job.status === 'error' ) {
      return job.error || 'Upload failed.';
    }

    return job.statusMessage || '';
  }

  function updateOverlayHeader( stats ) {
    var baseTitle = formatOverlayBaseTitle();
    var isBatch = jobs.length > 1;
    var titleText = baseTitle;

    if ( stats.activeCount > 0 ) {
      if ( isBatch ) {
        var currentNumber = Math.min( stats.completedCount + 1, stats.totalCount );
        titleText = baseTitle + ' (' + currentNumber + ' of ' + stats.totalCount + ')';
      }
    } else if ( stats.errorCount > 0 ) {
      if ( stats.completedCount > 0 ) {
        titleText = stats.completedCount + ' of ' + stats.totalCount + ' uploaded, ' + stats.errorCount + ' failed';
      } else {
        titleText = stats.errorCount === 1 ? 'Upload failed' : stats.errorCount + ' uploads failed';
      }
    }

    $overlayTitle.text( titleText );

    var firstFolder = jobs.length && jobs[ 0 ].context ? formatFolderBadge( jobs[ 0 ].context.folder ) : '';
    if ( firstFolder ) {
      $overlayFolder.text( firstFolder ).attr( 'title', firstFolder ).show();
    } else {
      $overlayFolder.text( '' ).removeAttr( 'title' ).hide();
    }
  }

  function renderOverlayItem( job, showItemCancel ) {
    var fileName = job.file && job.file.name ? job.file.name : 'File';
    var fileSize = job.file && typeof job.file.size === 'number'
      ? getReadableFileSizeString( job.file.size )
      : '';

    var $item = $( '<div class="fv-player-upload-overlay-item"></div>' )
      .attr( 'data-job-id', job.id )
      .addClass( 'is-' + job.status );

    var $row = $( '<div class="fv-player-upload-overlay-item-row"></div>' );
    var $name = $( '<span class="fv-player-upload-overlay-item-name"></span>' )
      .text( fileName )
      .attr( 'title', fileName );
    var $meta = $( '<div class="fv-player-upload-overlay-item-meta"></div>' );
    var $size = $( '<span class="fv-player-upload-overlay-item-size"></span>' ).text( fileSize );
    $meta.append( $size );

    if ( showItemCancel && isJobActive( job ) && job.status !== 'processing' ) {
      var $itemCancel = $( '<button type="button" class="fv-player-upload-overlay-item-cancel"></button>' )
        .attr( 'aria-label', 'Cancel upload for ' + fileName )
        .attr( 'title', 'Cancel' )
        .html( '&times;' )
        .on( 'click', function() {
          cancelJob( job );
        } );
      $meta.append( $itemCancel );
    }

    $row.append( $name, $meta );
    $item.append( $row );

    if ( job.status === 'validating' || job.status === 'preparing' || job.status === 'uploading' || job.status === 'processing' ) {
      var $progress = $( '<progress class="fv-player-upload-progress-native fv-player-upload-overlay-progress" max="100"></progress>' )
        .attr( 'aria-label', 'Upload progress for ' + fileName );

      if ( job.status === 'uploading' ) {
        var percent = job.total > 0 ? Math.min( 100, parseInt( job.loaded / job.total * 100, 10 ) ) : 0;
        $progress.attr( 'value', percent );
      }

      $item.append( $progress );
    }

    var $status = $( '<div class="fv-player-upload-overlay-status" role="status" aria-live="polite"></div>' );
    if ( job.status === 'error' && job.errorHtml ) {
      $status.html( job.errorHtml );
    } else if ( job.statusHtml ) {
      $status.html( job.statusHtml );
    } else {
      $status.text( getJobStatusText( job ) );
    }
    $item.append( $status );

    return $item;
  }

  function renderOverlay() {
    if ( ! hasOverlay() ) {
      return;
    }

    if ( ! jobs.length ) {
      setOverlayOpen( false );
      return;
    }

    var stats = computeBatchStats();
    var isBatch = jobs.length > 1;
    var hasErrors = stats.errorCount > 0;

    $overlayCard.toggleClass( 'is-error', stats.activeCount === 0 && hasErrors );

    updateOverlayHeader( stats );

    var prevScrollTop = $overlayItems[ 0 ] ? $overlayItems[ 0 ].scrollTop : 0;
    $overlayItems.empty();
    for ( var i = 0; i < jobs.length; i++ ) {
      $overlayItems.append( renderOverlayItem( jobs[ i ], isBatch ) );
    }
    if ( $overlayItems[ 0 ] ) {
      $overlayItems[ 0 ].scrollTop = prevScrollTop;
    }

    if ( stats.activeCount > 0 ) {
      var cancelLabel = isBatch ? 'Cancel All' : ( options.cancel_button_text || 'Cancel Upload' );
      $overlayCancel.text( cancelLabel ).show();
      $overlayClose.hide();
      setOverlayOpen( true );
    } else if ( hasErrors ) {
      $overlayCancel.hide();
      $overlayClose.show();
      setOverlayOpen( true );
      if ( $overlayClose[ 0 ] && typeof $overlayClose[ 0 ].focus === 'function' ) {
        $overlayClose[ 0 ].focus();
      }
    } else {
      // All jobs completed cleanly or were cancelled
      jobs = [];
      setOverlayOpen( false );
    }
  }

  function updateOverlayJobProgress( job ) {
    if ( ! hasOverlay() ) {
      return;
    }

    var $item = $overlayItems.find( '.fv-player-upload-overlay-item[data-job-id="' + job.id + '"]' );
    if ( ! $item.length ) {
      renderOverlay();
      return;
    }

    var percent = job.total > 0 ? Math.min( 100, parseInt( job.loaded / job.total * 100, 10 ) ) : 0;
    $item.find( '.fv-player-upload-overlay-progress' ).attr( 'value', percent ).show();
    $item.find( '.fv-player-upload-overlay-status' ).text( getJobStatusText( job ) );
  }

  function scrollActiveItemIntoView( job ) {
    if ( ! hasOverlay() || jobs.length <= 1 ) {
      return;
    }

    var $item = $overlayItems.find( '.fv-player-upload-overlay-item[data-job-id="' + job.id + '"]' );
    if ( $item[ 0 ] && typeof $item[ 0 ].scrollIntoView === 'function' ) {
      $item[ 0 ].scrollIntoView( { block: 'nearest' } );
    }
  }

  function closeWarning( e ) {
    ( e || window.event ).returnValue = true; // Gecko + IE
    return true; // Gecko + Webkit, Safari, Chrome etc.
  }

  function formatRemoteLockMessage( info ) {
    if ( info && info.total > 1 ) {
      return 'Upload in progress in another browser tab (' + info.current + ' of ' + info.total + '). Please wait until it finishes.';
    }
    return 'Upload in progress in another browser tab. Please wait until it finishes.';
  }

  function buildLockInfo() {
    var stats = computeBatchStats();
    var current = stats.totalCount > 0 ? Math.min( stats.completedCount + 1, stats.totalCount ) : 1;
    return {
      current: current,
      total: Math.max( 1, stats.totalCount )
    };
  }

  function syncRemoteLockUi( remoteInfo ) {
    if ( activeJobCount > 0 ) {
      return;
    }

    if ( remoteInfo ) {
      var msg = formatRemoteLockMessage( remoteInfo );
      $uploadButton.prop( 'disabled', true );
      $uploadInput.prop( 'disabled', true );
      $progressDiv.text( msg ).attr( 'title', msg ).addClass( 'is-remote-lock' );
      showingRemoteLockNotice = true;
    } else {
      $uploadButton.prop( 'disabled', false );
      $uploadInput.prop( 'disabled', false );
      if ( showingRemoteLockNotice ) {
        $progressDiv.text( '' ).removeAttr( 'title' ).removeClass( 'is-remote-lock' );
        showingRemoteLockNotice = false;
      }
    }
  }

  function markJobActive( job ) {
    if ( job._countedActive ) {
      return;
    }

    job._countedActive = true;
    activeJobCount++;

    if ( activeJobCount === 1 ) {
      window.addEventListener( 'beforeunload', closeWarning );
      if ( window.fv_player_media_browser && typeof window.fv_player_media_browser.set_upload_status === 'function' ) {
        window.fv_player_media_browser.set_upload_status( true );
      }
      fv_player_upload_tab_lock.acquire( buildLockInfo(), function() {
        cancelAllUploads( true );
        var info = fv_player_upload_tab_lock.getRemoteInfo();
        syncRemoteLockUi( info );
        alert( formatRemoteLockMessage( info ) );
      } );
    } else {
      fv_player_upload_tab_lock.updateStatus( buildLockInfo() );
    }
  }

  function markJobInactive( job ) {
    if ( ! job._countedActive ) {
      return;
    }

    job._countedActive = false;
    activeJobCount = Math.max( 0, activeJobCount - 1 );

    if ( activeJobCount === 0 ) {
      window.removeEventListener( 'beforeunload', closeWarning );
      if ( window.fv_player_media_browser && typeof window.fv_player_media_browser.set_upload_status === 'function' ) {
        window.fv_player_media_browser.set_upload_status( false );
      }
      fv_player_upload_tab_lock.release();
    } else {
      fv_player_upload_tab_lock.updateStatus( buildLockInfo() );
    }
  }

  function setUploadingUiState( isUploading ) {
    if ( hasOverlay() ) {
      return;
    }

    if ( isUploading ) {
      $uploadButton.hide();
      $cancelButton.show();
    } else {
      $cancelButton.hide();
      $uploadButton.show();
    }
  }

  function showInlineValidationError( error ) {
    if ( options.error_container && options.error_container.length ) {
      options.error_container.html( '<p>' + error + '</p>' ).show();
      options.error_container.one( 'click', function() {
        options.error_container.hide();
      } );
      $progressDiv.text( '' );
    } else {
      $progressDiv.text( error );
    }
  }

  function renderInlineProgress( uploadedSize, totalSize, speed ) {
    var progress = totalSize > 0 ? Math.min( 100, parseInt( uploadedSize / totalSize * 100, 10 ) ) : 0;

    $progressBar.css( 'width', progress + '%' );
    $progressDiv.text( 'Uploading...' );

    var label = getReadableFileSizeString( uploadedSize ) + ' / ' + getReadableFileSizeString( totalSize );
    if ( typeof speed === 'number' && ! isNaN( speed ) ) {
      label += " <span style='font-size:smaller'>(at " + getReadableFileSizeString( speed ) + 'ps)</span>';
    }

    $progressBarNumber.html( label ).css( { 'margin-left': -$progressBarNumber.width() / 2 } );
  }

  function recreate_file_input( input_name, input_class_name ) {
    var inputName = typeof input_name !== 'undefined' ? input_name : file_select_input_name;
    var inputClassName = typeof input_class_name !== 'undefined' ? input_class_name : file_select_input_class;

    if ( $uploadInput && $uploadInput.length ) {
      $uploadInput.remove();
    }

    var inputClasses = joinClasses( [
      prefixClass( 'file-input' ),
      'fv-player-upload-file-input',
      inputClassName
    ] );

    $uploadButton.after(
      '<input type="file"' + ( isMultiple ? ' multiple' : '' ) + ' accept="' + accept_types + '" class="' + inputClasses + '" name="' + inputName + '" />'
    );

    $uploadInput = $uploadDiv.find( inputClassName ? '.' + inputClassName : 'input[type="file"]' );
    $uploadInput.on( 'change', function() {
      var fileList = $uploadInput[ 0 ] && $uploadInput[ 0 ].files ? $uploadInput[ 0 ].files : null;
      if ( ! fileList || ! fileList.length ) {
        return;
      }

      if ( wizard_callback ) {
        wizard_callback( fileList[ 0 ] );
      } else if ( isMultiple ) {
        var selectedFiles = Array.prototype.slice.call( fileList );
        recreate_file_input( file_select_input_name, file_select_input_class );
        upload( selectedFiles );
      } else {
        upload( fileList[ 0 ] );
      }
    } );
  }

  function captureDefaultContext( file ) {
    var context = {
      folder: '',
      bucket: '',
      term_id: false
    };

    if ( window.fv_player_media_browser ) {
      if ( typeof window.fv_player_media_browser.get_current_folder === 'function' ) {
        context.folder = window.fv_player_media_browser.get_current_folder();
      }
      if ( typeof window.fv_player_media_browser.get_current_bucket === 'function' ) {
        context.bucket = window.fv_player_media_browser.get_current_bucket();
      }
      if ( typeof window.fv_player_media_browser.get_current_term_id === 'function' ) {
        context.term_id = window.fv_player_media_browser.get_current_term_id();
      }
    }

    if ( capture_context ) {
      var custom = capture_context( file, context );
      if ( custom && typeof custom === 'object' ) {
        $.extend( context, custom );
      }
    }

    return context;
  }

  function createJob( file, context ) {
    var job = {
      id: nextJobId++,
      file: file,
      context: context,
      status: 'queued',
      statusMessage: '',
      statusHtml: null,
      loaded: 0,
      total: file.size || 0,
      speed: null,
      error: null,
      errorHtml: null,
      validator: null,
      transport: null,
      postProcessXhr: null,
      _countedActive: false,
      isFinished: function() {
        return job.status === 'completed' || job.status === 'error' || job.status === 'cancelled';
      },
      setStatus: function( message ) {
        job.statusMessage = message || '';
        job.statusHtml = null;
        syncJobUi( job, 'status' );
      },
      fail: function( message ) {
        failJob( job, message, false );
      },
      failHtml: function( html ) {
        failJob( job, html, true );
      },
      cancel: function() {
        if ( job.isFinished() ) {
          return;
        }

        job.status = 'cancelled';

        if ( job.validator && typeof job.validator.cancel === 'function' ) {
          job.validator.cancel();
        }
        job.validator = null;

        if ( job.transport && typeof job.transport.cancel === 'function' ) {
          job.transport.cancel();
        }
        job.transport = null;

        if ( job.postProcessXhr && typeof job.postProcessXhr.abort === 'function' ) {
          job.postProcessXhr.abort();
        }
        job.postProcessXhr = null;

        markJobInactive( job );
      }
    };

    return job;
  }

  function finishInlineJobUi( job ) {
    if ( currentJob === job ) {
      currentJob = null;
      setUploadingUiState( false );
      recreate_file_input( file_select_input_name, file_select_input_class );
    }
  }

  function syncJobUi( job, event ) {
    if ( hasOverlay() ) {
      if ( event === 'status' && job.status === 'completed' ) {
        return;
      }

      renderOverlay();

      if ( event === 'start' ) {
        scrollActiveItemIntoView( job );
      } else if ( event === 'cancelled' && ! hasAnyActiveJobs() ) {
        $progressDiv.html( 'Upload cancelled.' );
      }
      return;
    }

    // Inline progress UI for custom containers (e.g. FV Player Uploader on the frontend)
    switch ( event ) {
      case 'start':
        setUploadingUiState( true );
        $progressBar.css( 'width', '0px' );
        $progressBarNumber.text( '' );
        $progressDiv.text( 'Preparing upload...' );
        break;
      case 'uploading':
        $progressDiv.text( 'Uploading...' );
        $progressBarDiv.show();
        break;
      case 'processing':
        $progressDiv.text( upload_success_message );
        break;
      case 'status':
        $progressDiv.text( job.statusMessage );
        break;
      case 'validation_error':
        finishInlineJobUi( job );
        showInlineValidationError( job.error );
        $progressBarDiv.hide();
        break;
      case 'error':
        if ( job.errorHtml ) {
          $progressDiv.html( job.errorHtml );
        } else {
          $progressDiv.text( job.error );
        }
        $progressBarDiv.hide();
        finishInlineJobUi( job );
        break;
      case 'cancelled':
        finishInlineJobUi( job );
        $progressDiv.html( 'Upload cancelled.' );
        $progressBarDiv.hide();
        break;
      case 'finished':
        finishInlineJobUi( job );
        break;
    }
  }

  function syncJobProgress( job, uploadedSize, totalSize, speed ) {
    if ( hasOverlay() ) {
      updateOverlayJobProgress( job );
    } else {
      renderInlineProgress( uploadedSize, totalSize, speed );
    }
  }

  function failJob( job, message, isHtml ) {
    job.status = 'error';
    job.error = isHtml ? '' : ( message || 'Upload failed.' );
    job.errorHtml = isHtml ? ( message || 'Upload failed.' ) : null;
    markJobInactive( job );
    if ( activeValidationJob === job ) {
      activeValidationJob = null;
      processNextValidation();
    }
    if ( activeUploadJob === job ) {
      activeUploadJob = null;
      processNextJob();
    }
    syncJobUi( job, 'error' );
  }

  function cancelJob( job ) {
    if ( ! job || job.isFinished() ) {
      return;
    }

    var wasActiveValidation = ( activeValidationJob === job );
    var wasActiveUpload = ( activeUploadJob === job );
    job.cancel();

    if ( wasActiveValidation ) {
      activeValidationJob = null;
    }
    if ( wasActiveUpload ) {
      activeUploadJob = null;
    }

    upload_error_callback( job );

    if ( wasActiveValidation ) {
      processNextValidation();
    }
    if ( wasActiveUpload ) {
      processNextJob();
    }
    syncJobUi( job, 'cancelled' );
  }

  function cancelAllUploads( forceResetUi ) {
    var activeJobs = jobs.filter( function( job ) {
      return isJobActive( job );
    } );

    activeValidationJob = null;
    activeUploadJob = null;

    if ( activeJobs.length ) {
      for ( var i = 0; i < activeJobs.length; i++ ) {
        activeJobs[ i ].cancel();
        upload_error_callback( activeJobs[ i ] );
      }
      jobs = [];
      currentJob = null;
      setUploadingUiState( false );
      recreate_file_input( file_select_input_name, file_select_input_class );
      setOverlayOpen( false );
      $progressDiv.html( 'Upload cancelled.' );
      $progressBarDiv.hide();
    } else if ( forceResetUi ) {
      jobs = [];
      currentJob = null;
      setUploadingUiState( false );
      recreate_file_input( file_select_input_name, file_select_input_class );
      setOverlayOpen( false );
      $progressDiv.html( 'Upload cancelled.' );
      $progressBarDiv.hide();
      upload_error_callback( null );
    }
  }

  function validateJob( job ) {
    activeValidationJob = job;
    job.status = 'validating';
    markJobActive( job );

    if ( ! hasOverlay() ) {
      currentJob = job;
      syncJobUi( job, 'start' );
    } else {
      renderOverlay();
    }

    var validator = validate_file( job, {
      onSuccess: function() {
        job.validator = null;
        if ( activeValidationJob === job ) {
          activeValidationJob = null;
        }
        if ( job.isFinished() ) {
          processNextValidation();
          return;
        }

        job.status = 'ready';
        renderOverlay();
        processNextJob();
        processNextValidation();
      },
      onError: function( error ) {
        job.validator = null;
        if ( activeValidationJob === job ) {
          activeValidationJob = null;
        }
        if ( job.isFinished() ) {
          processNextValidation();
          return;
        }

        job.status = 'error';
        job.error = error;
        markJobInactive( job );
        syncJobUi( job, 'validation_error' );
        upload_error_callback( job );
        processNextValidation();
      }
    } ) || null;

    if ( ! job.isFinished() && job.status === 'validating' ) {
      job.validator = validator;
    }
  }

  function processNextValidation() {
    if ( ! validate_file || activeValidationJob ) {
      return;
    }

    for ( var i = 0; i < jobs.length; i++ ) {
      if ( jobs[ i ].status === 'queued' ) {
        validateJob( jobs[ i ] );
        return;
      }
    }
  }

  function processNextJob() {
    if ( activeUploadJob ) {
      return;
    }

    var readyStatus = validate_file ? 'ready' : 'queued';
    for ( var i = 0; i < jobs.length; i++ ) {
      if ( jobs[ i ].status === readyStatus ) {
        runJob( jobs[ i ] );
        return;
      }
    }
  }

  function runJob( job ) {
    activeUploadJob = job;
    currentJob = job;
    markJobActive( job );

    syncJobUi( job, 'start' );

    function releaseUploadSlot() {
      if ( activeUploadJob === job ) {
        activeUploadJob = null;
      }
      processNextJob();
    }

    function handleValidationError( error ) {
      if ( job.isFinished() ) {
        return;
      }

      job.status = 'error';
      job.error = error;
      markJobInactive( job );
      releaseUploadSlot();

      syncJobUi( job, 'validation_error' );

      upload_error_callback( job );
    }

    function handleUploadError( message ) {
      if ( job.isFinished() ) {
        return;
      }

      job.status = 'error';
      job.error = message || 'Upload failed.';
      markJobInactive( job );
      releaseUploadSlot();

      syncJobUi( job, 'error' );

      upload_error_callback( job );
    }

    function handleComplete( data ) {
      if ( job.isFinished() ) {
        return;
      }

      job.status = 'processing';
      job.loaded = job.total;
      job.speed = 0;

      // Transfer finished; start the next queued upload while post-upload processing runs
      releaseUploadSlot();

      syncJobUi( job, 'processing' );

      var postProcessFailed = false;

      function finalizeComplete() {
        job.postProcessXhr = null;
        if ( job.status === 'cancelled' || job.status === 'error' ) {
          return;
        }

        if ( postProcessFailed ) {
          job.status = 'error';
          if ( ! job.error && ! job.errorHtml ) {
            job.error = 'Post-upload processing failed.';
          }
          markJobInactive( job );
          if ( activeUploadJob === job ) {
            activeUploadJob = null;
          }
          syncJobUi( job, 'finished' );
          return;
        }

        job.status = 'completed';
        markJobInactive( job );
        if ( activeUploadJob === job ) {
          activeUploadJob = null;
        }

        syncJobUi( job, 'finished' );
      }

      var callbackResult;
      if ( upload_success_callback ) {
        callbackResult = upload_success_callback( data, job );
      }

      if ( callbackResult && typeof callbackResult.abort === 'function' ) {
        job.postProcessXhr = callbackResult;
      }

      if ( callbackResult && typeof callbackResult.done === 'function' && typeof callbackResult.fail === 'function' ) {
        callbackResult
          .done( function( resp ) {
            if ( resp && resp.error ) {
              postProcessFailed = true;
            }
          } )
          .fail( function() {
            postProcessFailed = true;
          } );
      }

      if ( callbackResult && typeof callbackResult.always === 'function' ) {
        callbackResult.always( finalizeComplete );
      } else if ( callbackResult && typeof callbackResult.then === 'function' ) {
        callbackResult.then(
          function( resp ) {
            if ( resp && resp.error ) {
              postProcessFailed = true;
            }
            finalizeComplete();
          },
          function() {
            postProcessFailed = true;
            finalizeComplete();
          }
        );
      } else {
        finalizeComplete();
      }
    }

    function startTransport() {
      if ( job.isFinished() ) {
        return;
      }

      job.status = 'preparing';
      renderOverlay();

      upload_start_callback( job );

      if ( ! create_transport ) {
        handleUploadError( 'Upload failed: no upload transport configured.' );
        return;
      }

      job.transport = create_transport( job, {
        onPrepareCompleted: function() {
          if ( job.isFinished() ) {
            return;
          }
          job.status = 'uploading';
          syncJobUi( job, 'uploading' );
        },
        onProgress: function( uploadedSize, totalSize, speed ) {
          if ( job.isFinished() ) {
            return;
          }
          job.loaded = uploadedSize;
          job.total = totalSize;
          if ( typeof speed === 'number' ) {
            job.speed = speed;
          }
          syncJobProgress( job, uploadedSize, totalSize, speed );
        },
        onComplete: handleComplete,
        onError: handleUploadError,
        onValidationError: handleValidationError
      } );

      if ( job.transport && typeof job.transport.start === 'function' ) {
        job.transport.start();
      }
    }

    startTransport();
  }

  function normalizeFiles( input ) {
    if ( ! input ) {
      return [];
    }

    if ( ( window.File && input instanceof window.File ) || ( typeof input === 'object' && typeof input.name === 'string' && typeof input.size === 'number' ) ) {
      return [ input ];
    }

    if ( typeof input.length === 'number' ) {
      var list = [];
      for ( var i = 0; i < input.length; i++ ) {
        if ( input[ i ] ) {
          list.push( input[ i ] );
        }
      }
      return list;
    }

    return [];
  }

  function upload( filesInput ) {
    var files = normalizeFiles( filesInput );
    if ( ! files.length ) {
      return null;
    }

    if ( fv_player_upload_tab_lock.isLockedByOtherTab() ) {
      var remoteInfo = fv_player_upload_tab_lock.getRemoteInfo();
      syncRemoteLockUi( remoteInfo );
      alert( formatRemoteLockMessage( remoteInfo ) );
      return null;
    }

    var singleCall = ( window.File && filesInput instanceof window.File ) || ( typeof filesInput === 'object' && typeof filesInput.name === 'string' && typeof filesInput.size === 'number' );

    if ( ! isMultiple ) {
      if ( currentJob && ! currentJob.isFinished() ) {
        return null;
      }
      files = [ files[ 0 ] ];
    }

    // Starting a new batch after previous uploads finished: clear old finished items
    if ( jobs.length && ! hasAnyActiveJobs() ) {
      jobs = [];
    }

    var createdJobs = [];
    for ( var i = 0; i < files.length; i++ ) {
      var file = files[ i ];
      var preflightResult = preflight_check ? preflight_check( file ) : true;
      if ( preflightResult === false ) {
        break;
      }

      var preflightError = ( preflightResult && typeof preflightResult === 'object' && preflightResult.error )
        ? preflightResult.error
        : ( typeof preflightResult === 'string' && preflightResult.length ? preflightResult : '' );

      if ( preflightError && ! hasOverlay() ) {
        alert( preflightError );
        continue;
      }

      var job = createJob( file, captureDefaultContext( file ) );
      jobs.push( job );
      createdJobs.push( job );

      if ( preflightError ) {
        job.status = 'error';
        job.error = preflightError;
      } else {
        markJobActive( job );
      }
    }

    if ( ! createdJobs.length ) {
      return singleCall ? null : [];
    }

    if ( activeJobCount > 0 ) {
      fv_player_upload_tab_lock.updateStatus( buildLockInfo() );
    }

    renderOverlay();

    processNextValidation();
    processNextJob();

    return singleCall ? createdJobs[ 0 ] : createdJobs;
  }

  function resolveModalFrame( frame ) {
    if ( frame && frame.$el && frame.$el.length ) {
      return frame.$el;
    }
    if ( window.fv_player_media_browser && typeof window.fv_player_media_browser.get_frame_el === 'function' ) {
      return window.fv_player_media_browser.get_frame_el();
    }
    return $();
  }

  function resolveModalToolbarContainer( frame ) {
    var $frame = resolveModalFrame( frame );
    var $container = $frame.length ? $frame.find( '.media-frame-toolbar .media-toolbar-secondary' ) : $();
    if ( ! $container.length ) {
      $container = $( '.media-modal .media-frame-toolbar .media-toolbar-secondary' );
    }

    return $container;
  }

  function resolveOverlayHost( frame ) {
    var $frame = resolveModalFrame( frame );
    if ( $frame.length ) {
      if ( $frame.hasClass( 'media-frame' ) ) {
        return $frame;
      }
      var $mediaFrame = $frame.find( '.media-frame' ).first();
      if ( $mediaFrame.length ) {
        return $mediaFrame;
      }
    }

    return $( '.media-modal .media-frame' ).first();
  }

  function bindElements( $targetDiv, $targetOverlay ) {
    $uploadDiv = $targetDiv;
    $uploadButton = $targetDiv.find( '.fv-player-upload-buttons > button:not(.fv-player-upload-cancel-btn)' ).first();
    $cancelButton = $targetDiv.find( '.fv-player-upload-cancel-btn' ).first();
    $uploadInput = $targetDiv.find( file_select_input_class ? '.' + file_select_input_class : 'input[type="file"]' );
    $progressDiv = $targetDiv.find( '.fv-player-upload-progress' );
    $progressBarDiv = $targetDiv.find( '.fv-player-upload-progress-enclosure' );
    $progressBar = $targetDiv.find( '.fv-player-upload-progress-bar' );
    $progressBarNumber = $targetDiv.find( '.fv-player-upload-progress-number' );

    if ( $targetOverlay && $targetOverlay.length ) {
      $overlay = $targetOverlay;
      $overlayCard = $targetOverlay.find( '.fv-player-upload-overlay-card' );
      $overlayTitle = $targetOverlay.find( '.fv-player-upload-overlay-title' );
      $overlayFolder = $targetOverlay.find( '.fv-player-upload-overlay-folder' );
      $overlayItems = $targetOverlay.find( '.fv-player-upload-overlay-items' );
      $overlayCancel = $targetOverlay.find( '.fv-player-upload-overlay-cancel' );
      $overlayClose = $targetOverlay.find( '.fv-player-upload-overlay-close' );
    }
  }

  function handleModalCloseCancel() {
    cancelAllUploads( false );
  }

  function registerCancelHandler() {
    if ( window.fv_player_media_browser && typeof window.fv_player_media_browser.register_upload_cancel_handler === 'function' ) {
      window.fv_player_media_browser.register_upload_cancel_handler( handleModalCloseCancel );
    }
  }

  function initOverlayElement( $host ) {
    if ( options.container || ! $host || ! $host.length ) {
      return $();
    }

    var selector = options.tab_id
      ? '.fv-player-upload-overlay[data-tab-id="' + options.tab_id + '"]'
      : '.fv-player-upload-overlay';
    var $existing = $host.children( selector );
    if ( $existing.length ) {
      return $existing.first();
    }

    var cancelText = options.cancel_button_text || 'Cancel Upload';
    var $panel = $(
      '<div class="fv-player-upload-overlay" role="region" aria-label="Upload progress">'
      + '<div class="fv-player-upload-overlay-card">'
      + '<div class="fv-player-upload-overlay-header">'
      + '<h2 class="fv-player-upload-overlay-title"></h2>'
      + '<span class="fv-player-upload-overlay-folder" style="display: none"></span>'
      + '</div>'
      + '<div class="fv-player-upload-overlay-items"></div>'
      + '<div class="fv-player-upload-overlay-actions">'
      + '<button type="button" class="button button-secondary button-large fv-player-upload-overlay-cancel">' + cancelText + '</button>'
      + '<button type="button" class="button button-primary button-large fv-player-upload-overlay-close" style="display: none">Close</button>'
      + '</div>'
      + '</div>'
      + '</div>'
    );

    if ( options.tab_id ) {
      $panel.attr( 'data-tab-id', options.tab_id );
    }

    $panel.find( '.fv-player-upload-overlay-cancel' ).on( 'click', function() {
      var activeCount = computeBatchStats().activeCount;
      if ( activeCount > 0 ) {
        var confirmMessage = activeCount > 1
          ? 'Are you sure you want to cancel all ' + activeCount + ' remaining uploads?'
          : 'Are you sure you want to cancel this upload?';
        if ( ! window.confirm( confirmMessage ) ) {
          return;
        }
      }
      cancelAllUploads( true );
    } );

    $panel.find( '.fv-player-upload-overlay-close' ).on( 'click', function() {
      jobs = [];
      setOverlayOpen( false );
    } );

    // Allow dropping additional files directly onto the overlay while a batch is uploading
    if ( isMultiple ) {
      var dragDepth = 0;

      $panel.on( 'dragenter', function( e ) {
        var dt = e.originalEvent && e.originalEvent.dataTransfer;
        if ( ! dt || ! dt.types || Array.prototype.indexOf.call( dt.types, 'Files' ) === -1 ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        dragDepth++;
        $panel.find( '.fv-player-upload-overlay-card' ).addClass( 'is-dragover' );
      } );

      $panel.on( 'dragover', function( e ) {
        e.preventDefault();
        e.stopPropagation();
      } );

      $panel.on( 'dragleave', function( e ) {
        e.preventDefault();
        e.stopPropagation();
        dragDepth = Math.max( 0, dragDepth - 1 );
        if ( dragDepth === 0 ) {
          $panel.find( '.fv-player-upload-overlay-card' ).removeClass( 'is-dragover' );
        }
      } );

      $panel.on( 'drop', function( e ) {
        e.preventDefault();
        e.stopPropagation();
        dragDepth = 0;
        $panel.find( '.fv-player-upload-overlay-card' ).removeClass( 'is-dragover' );

        var droppedFiles = e.originalEvent && e.originalEvent.dataTransfer && e.originalEvent.dataTransfer.files;
        if ( droppedFiles && droppedFiles.length ) {
          upload( droppedFiles );
        }
      } );
    }

    $host.append( $panel );
    return $panel;
  }

  function initUploaderElements( $targetDiv, $overlayHost ) {
    var $targetOverlay = initOverlayElement( $overlayHost );

    if ( $targetDiv.data( 'fvUploaderInitialized' ) ) {
      bindElements( $targetDiv, $targetOverlay );
      syncRemoteLockUi( fv_player_upload_tab_lock.getRemoteInfo() );
      fv_player_upload_tab_lock.refresh();
      return;
    }
    $targetDiv.data( 'fvUploaderInitialized', true );

    var
      upload_button_class = options.upload_button_class || '',
      upload_button_text = options.upload_button_text || 'Upload',
      cancel_button_class = options.cancel_button_class || '',
      cancel_button_text = options.cancel_button_text || 'Cancel Upload',
      upload_progress_class = options.upload_progress_class || '',
      upload_progress_bar_enclosure_class = options.upload_progress_bar_enclosure_class || '',
      upload_progress_bar_class = options.upload_progress_bar_class || '',
      upload_progress_bar_number_class = options.upload_progress_bar_number_class || '';

    var buttonsWrapClasses = joinClasses( [ prefixClass( 'buttons' ), 'fv-player-upload-buttons' ] );
    var cancelBtnClasses = joinClasses( [
      'button media-button button-primary button-large',
      prefixClass( 'cancel-btn' ),
      'fv-player-upload-cancel-btn',
      cancel_button_class
    ] );
    var progressWrapClasses = joinClasses( [ prefixClass( 'wrap' ), 'fv-player-upload-wrap' ] );
    var progressTextClasses = joinClasses( [ prefixClass( 'progress' ), 'fv-player-upload-progress', upload_progress_class ] );
    var progressEnclosureClasses = joinClasses( [ prefixClass( 'progress-enclosure' ), 'fv-player-upload-progress-enclosure', upload_progress_bar_enclosure_class ] );
    var progressBarClasses = joinClasses( [ prefixClass( 'progress-bar' ), 'fv-player-upload-progress-bar', upload_progress_bar_class ] );
    var progressNumberClasses = joinClasses( [ prefixClass( 'progress-number' ), 'fv-player-upload-progress-number', upload_progress_bar_number_class ] );

    $uploadButton = $( '<button type="button" class="button media-button button-primary button-large ' + upload_button_class + '">' + upload_button_text + '</button>' );
    $cancelButton = $( '<button type="button" class="' + cancelBtnClasses + '">' + cancel_button_text + '</button>' );

    var $buttons = $( '<div class="' + buttonsWrapClasses + '"></div>' );
    $buttons.append( $uploadButton );
    $buttons.append( $cancelButton );

    if ( options.upload_button_extra_html ) {
      $buttons.append( options.upload_button_extra_html );
    }

    $targetDiv.append( $buttons );

    var upload_interface = '<div class="' + progressWrapClasses + '">'
      + '<div class="' + progressTextClasses + '"></div>'
      + '<div class="' + progressEnclosureClasses + '">'
      + '<div class="' + progressBarClasses + '"></div>'
      + '<div class="' + progressNumberClasses + '"></div>'
      + '</div>'
      + '</div>';

    $targetDiv.append( upload_interface );

    bindElements( $targetDiv, $targetOverlay );

    $progressBar.css( 'width', '0px' );
    $progressBarNumber.text( '' );

    recreate_file_input( file_select_input_name, file_select_input_class );

    syncRemoteLockUi( fv_player_upload_tab_lock.getRemoteInfo() );
    fv_player_upload_tab_lock.refresh();

    $uploadButton.on( 'click', function() {
      if ( fv_player_upload_tab_lock.isLockedByOtherTab() ) {
        syncRemoteLockUi( fv_player_upload_tab_lock.getRemoteInfo() );
        return;
      }
      $uploadInput.trigger( 'click' );
    } );

    $cancelButton.on( 'click', function() {
      cancelAllUploads( true );
    } );
  }

  fv_player_upload_tab_lock.subscribe( syncRemoteLockUi );

  // Are we loading into a custom element?
  if ( options.container ) {
    debug_log( 'Loading into custom element', options.container );

    if ( ! $uploadDiv || ! $uploadDiv.length ) {
      $uploadDiv = $( '<div class="fv-player-upload_buttons"></div>' );
      if ( options.wrap_id ) {
        $uploadDiv.attr( 'id', options.wrap_id );
      }
      options.container.append( $uploadDiv );
    }

    initUploaderElements( $uploadDiv, $() );

  // Otherwise load for WordPress Media Library modal.
  } else {
    debug_log( 'Loading into WordPress Media Library modal' );

    registerCancelHandler();

    $( document ).on( 'mediaBrowserOpen', function( event, frame ) {
      debug_log( 'Media Browser Open' );

      registerCancelHandler();

      var $container = resolveModalToolbarContainer( frame );
      if ( ! $container.length ) {
        return;
      }

      var selector = '.fv-player-upload_buttons[data-tab-id="' + options.tab_id + '"]';
      var $existing = $container.children( selector );

      if ( $existing.length ) {
        $uploadDiv = $existing.first();
      } else {
        $uploadDiv = $( '<div class="fv-player-upload_buttons" style="display: none"></div>' )
          .attr( 'data-tab-id', options.tab_id );
        if ( options.wrap_id ) {
          $uploadDiv.attr( 'id', options.wrap_id );
        }
        $container.append( $uploadDiv );
      }

      initUploaderElements( $uploadDiv, resolveOverlayHost( frame ) );
    } );

    if ( options.handle_drop && options.tab_id ) {
      $( document ).on( 'media_browser_drop_event', function( e, tab_id, files ) {
        if ( tab_id === options.tab_id && files && files.length ) {
          upload( isMultiple ? files : files[ 0 ] );
        }
      } );
    }
  }

  return {
    supports_multiple: isMultiple,
    update_progress_bar_text: function( txt ) {
      $progressDiv.html( txt );
      // Legacy single-file callers (older fv-player-coconut) call update_progress_bar_text()
      // instead of job.setStatus() / job.failHtml()
      if ( hasOverlay() && $overlay.hasClass( 'is-open' ) && jobs.length === 1 ) {
        jobs[ 0 ].statusHtml = txt;
        $overlayItems.find( '.fv-player-upload-overlay-status' ).html( txt );
      }
    },
    hide_progress_bar: function() {
      if ( ! hasOverlay() ) {
        $progressBarDiv.hide();
      }
    },
    upload: upload,
    recreate_file_input: recreate_file_input,
    cancel_all: function() {
      cancelAllUploads( true );
    },
    get_jobs: function() {
      return jobs.slice();
    }
  };
}
