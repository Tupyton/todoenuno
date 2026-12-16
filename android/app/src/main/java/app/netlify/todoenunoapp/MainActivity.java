package app.netlify.todoenunoapp;

import android.os.Bundle;

import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    /**
     * True when Android closed the app in the background to free memory and is now opening it again
     * where the user left it; false on a normal start (from the icon after closing it from recents, etc.).
     */
    boolean restored;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        restored = savedInstanceState != null;
        // The app's own plugins are registered before the page loads.
        registerPlugin(DownloaderPlugin.class);
        registerPlugin(SpeechPlugin.class);
        registerPlugin(ComponentsPlugin.class);
        registerPlugin(ShareTargetPlugin.class);
        registerPlugin(StickersPlugin.class);
        registerPlugin(AppStatePlugin.class);
        super.onCreate(savedInstanceState);
        // Until the page draws itself, the WebView shows its own background: the page's colour, light or
        // dark as the phone is, instead of plain white or black.
        getBridge().getWebView().setBackgroundColor(ContextCompat.getColor(this, R.color.app_background));
    }
}
