package app.netlify.todoenunoapp;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Tells the page whether Android restarted the app after closing it in the background, so it can
 * reopen the tool the user was in instead of the home screen.
 */
@CapacitorPlugin(name = "AppState")
public class AppStatePlugin extends Plugin {
    @PluginMethod
    public void wasRestored(PluginCall call) {
        JSObject result = new JSObject();
        result.put("restored", getActivity() instanceof MainActivity && ((MainActivity) getActivity()).restored);
        call.resolve(result);
    }
}
