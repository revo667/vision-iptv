package com.revo667.vision;

import android.content.Context;
import android.content.pm.ApplicationInfo;

import androidx.annotation.OptIn;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * TV'de canlı yayın önizlemesi. Önizleme ile tam ekran aynı ExoPlayer'ı kullanır: tam ekrana geçerken
 * ve geri dönerken yalnızca görüntü yüzeyi değişir, yayın yeniden yüklenmez. Yalnızca ana iş parçacığında kullanılır.
 */
@OptIn(markerClass = UnstableApi.class)
final class LivePlayer {
    /** Önizlemenin elindeki oynatıcı; tam ekran devraldığında null olur. */
    static ExoPlayer player;
    static String channelId;
    static int urlIdx;
    private static JSONArray urls;
    private static Player.Listener listener;

    private LivePlayer() {
    }

    static ExoPlayer create(Context ctx, String audioLang, String subLang) {
        Context app = ctx.getApplicationContext();
        DefaultTrackSelector selector = new DefaultTrackSelector(app);
        DefaultTrackSelector.Parameters.Builder p = selector.buildUponParameters();
        if (!audioLang.isEmpty()) p.setPreferredAudioLanguage(audioLang);
        if (!subLang.isEmpty() && !subLang.equals("off")) p.setPreferredTextLanguage(subLang);
        selector.setParameters(p);

        // ExoPlayer + cihazın çözemediği sesler için FFmpeg (AC3, E-AC3, DTS, TrueHD…)
        DefaultRenderersFactory rf = new DefaultRenderersFactory(app)
                .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
                .setEnableDecoderFallback(true);
        // API ile aynı ağ katmanı: şifreli DNS + IPv4 önceliği, http↔https yönlendirmeleri
        OkHttpDataSource.Factory http = new OkHttpDataSource.Factory(Net.client()).setUserAgent(ApiProxy.USER_AGENT);
        ExoPlayer pl = new ExoPlayer.Builder(app, rf)
                .setTrackSelector(selector)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(new DefaultDataSource.Factory(app, http)))
                .setSeekBackIncrementMs(10000)
                .setSeekForwardIncrementMs(10000)
                .build();
        if ((app.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            pl.addAnalyticsListener(new androidx.media3.exoplayer.util.EventLogger());
        }
        return pl;
    }

    static MediaItem mediaItem(String url) {
        MediaItem.Builder b = new MediaItem.Builder().setUri(url);
        if (url.toLowerCase().contains(".m3u8")) b.setMimeType(MimeTypes.APPLICATION_M3U8);
        return b.build();
    }

    /** Önizlemeyi başlatır. Oynatıcı zaten bu kanaldaysa (tam ekrandan dönüş) yayına dokunmaz. */
    static void preview(Context ctx, JSONObject o) {
        String id = o.optString("id");
        JSONArray u = o.optJSONArray("urls");
        if (u == null) u = new JSONArray();
        boolean same = player != null && id.equals(channelId) && player.getPlaybackState() != Player.STATE_IDLE
                && player.getPlaybackState() != Player.STATE_ENDED;
        urls = u;
        if (player == null) player = create(ctx, o.optString("audioLang", ""), o.optString("subLang", ""));
        listen();
        player.setVolume((float) o.optDouble("volume", 1));
        if (same) {
            player.setPlayWhenReady(true);
            emitState();
            return;
        }
        channelId = id;
        urlIdx = 0;
        load();
    }

    private static void load() {
        if (urlIdx >= urls.length()) {
            emit("error", "Kanal yayını açılamadı. Kanal şu an kapalı olabilir.");
            return;
        }
        player.setMediaItem(mediaItem(urls.optString(urlIdx)));
        player.prepare();
        player.setPlayWhenReady(true);
    }

    private static void listen() {
        if (listener != null) return;
        listener = new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_ENDED) load(); // yayın koptu → yeniden bağlan
                else emitState();
            }

            @Override
            public void onPlayerError(PlaybackException e) {
                if (e.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
                    player.seekToDefaultPosition();
                    player.prepare();
                    return;
                }
                urlIdx++;
                load();
            }
        };
        player.addListener(listener);
    }

    private static void emitState() {
        int s = player.getPlaybackState();
        if (s == Player.STATE_READY) emit("ready", null);
        else if (s == Player.STATE_BUFFERING) emit("loading", null);
    }

    private static void emit(String state, String msg) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "preview");
            o.put("id", channelId);
            o.put("state", state);
            if (msg != null) o.put("msg", msg);
            PlayerSession.emit(o);
        } catch (Exception ignored) {
        }
    }

    /** Tam ekran, aynı kanal çalıyorsa oynatıcıyı devralır; değilse önizleme kapatılır ve null döner. */
    static ExoPlayer take(String id) {
        int s = player != null ? player.getPlaybackState() : Player.STATE_IDLE;
        if (!id.equals(channelId) || (s != Player.STATE_READY && s != Player.STATE_BUFFERING)) {
            release();
            return null;
        }
        ExoPlayer p = player;
        p.removeListener(listener);
        listener = null;
        player = null;
        return p;
    }

    /** Tam ekran kapanırken oynatıcıyı önizlemeye geri verir. */
    static void giveBack(ExoPlayer p, String id, int idx) {
        release();
        player = p;
        channelId = id;
        urlIdx = idx;
    }

    static void release() {
        if (player != null) player.release();
        player = null;
        listener = null;
        channelId = null;
    }
}
