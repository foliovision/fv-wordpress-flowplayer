/*
 *  Video speed localstorage
 */
flowplayer( function(api,root) {

  // localstorage disabled by admin
  if( typeof(fv_flowplayer_conf.disable_localstorage) != 'undefined' ) {
    return;
  }

  api.on('speed', function(ev, _a, rate) {
    try {
      window.localStorage.fv_player_speed = rate;
    } catch(e) {}
  });

  api.on('ready', function() {
    var speed = false;
    try {
      speed = window.localStorage && window.localStorage.fv_player_speed;
    } catch(e) {}

    if ( speed && jQuery(root).find('strong.fp-speed').is(":visible") ) {
      api.speed(parseFloat(speed));
    }

    if( jQuery(root).data('volume') == 0 ) {
      api.mute(true,true);
    }
  });

});