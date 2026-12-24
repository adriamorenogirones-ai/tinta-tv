package app.tintatv.player;

import static org.junit.Assert.assertEquals;

import java.net.URL;
import org.junit.Test;

public class LogoProxyTest {
    private static void check(String url, boolean expected) throws Exception {
        assertEquals(url, expected, LogoProxy.isPublicHttp(new URL(url)));
    }

    @Test
    public void soloDireccionesDeInternet() throws Exception {
        check("http://93.184.216.34/logo.png", true);
        check("https://8.8.8.8/logo.png", true);
        check("http://192.168.1.1/reboot", false);
        check("http://10.0.0.5/a.png", false);
        check("http://172.16.3.4/a.png", false);
        check("http://169.254.169.254/latest", false);
        check("http://127.0.0.1:8090/a.png", false);
        check("http://localhost/a.png", false);
        check("http://0.0.0.0/a.png", false);
        check("http://[::1]/a.png", false);
        check("http://[fd00::1]/a.png", false);
        check("ftp://8.8.8.8/a.png", false);
    }
}
