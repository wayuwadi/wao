package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.WeatherService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class WeatherControllerTest {

    private final WeatherService service = mock(WeatherService.class);
    private final CurrentMember current = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(current.accountId(any())).thenReturn("acc-1");
        when(current.id(any())).thenReturn("wg");
        mvc = MockMvcBuilders.standaloneSetup(new WeatherController(service, current)).build();
    }

    @Test
    void locationsAndForecastSupportEtag304InvalidationQueryAndAccountIsolation() throws Exception {
        List<WeatherService.Location> locations1 = List.of(
                new WeatherService.Location("杭州 · 浙江 · 中国", 30.27, 120.15));
        List<WeatherService.Location> locations2 = List.of(
                new WeatherService.Location("杭州 · 浙江 · 中国", 30.27, 120.15),
                new WeatherService.Location("杭州西湖 · 浙江 · 中国", 30.25, 120.13));
        WeatherService.Forecast forecast1 = new WeatherService.Forecast(
                "2026-12-31T08:00:00Z",
                List.of(new WeatherService.Day("2026-12-31", 1, 3.0, 11.0, 10.0, 12.0)));
        WeatherService.Forecast forecast2 = new WeatherService.Forecast(
                "2026-12-31T09:00:00Z",
                List.of(new WeatherService.Day("2026-12-31", 3, 4.0, 12.0, 20.0, 14.0)));

        when(service.locations("杭州")).thenReturn(locations1);
        when(service.locations("杭州西湖")).thenReturn(locations2);
        when(service.forecast(30.27, 120.15)).thenReturn(forecast1);
        when(service.forecast(31.23, 121.47)).thenReturn(forecast2);

        // GET /api/weather/locations
        MvcResult firstLoc = mvc.perform(get("/api/weather/locations").param("query", "杭州"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0].name").value("杭州 · 浙江 · 中国"))
                .andReturn();
        String locEtag = firstLoc.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(locEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstLoc.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        MvcResult cachedLoc = mvc.perform(get("/api/weather/locations")
                        .param("query", "杭州")
                        .header(HttpHeaders.IF_NONE_MATCH, locEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, locEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedLoc.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        when(service.locations("杭州")).thenReturn(locations2);
        String updatedLocEtag = mvc.perform(get("/api/weather/locations")
                        .param("query", "杭州")
                        .header(HttpHeaders.IF_NONE_MATCH, locEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedLocEtag).isNotBlank().isNotEqualTo(locEtag);

        String otherQueryLocEtag = mvc.perform(get("/api/weather/locations")
                        .param("query", "杭州西湖")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedLocEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherQueryLocEtag).isNotBlank().isNotEqualTo(updatedLocEtag);

        // GET /api/weather/forecast
        MvcResult firstForecast = mvc.perform(get("/api/weather/forecast")
                        .param("latitude", "30.27")
                        .param("longitude", "120.15"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.fetchedAt").value("2026-12-31T08:00:00Z"))
                .andReturn();
        String forecastEtag = firstForecast.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(forecastEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstForecast.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        MvcResult cachedForecast = mvc.perform(get("/api/weather/forecast")
                        .param("latitude", "30.27")
                        .param("longitude", "120.15")
                        .header(HttpHeaders.IF_NONE_MATCH, forecastEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, forecastEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedForecast.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        when(service.forecast(30.27, 120.15)).thenReturn(forecast2);
        String updatedForecastEtag = mvc.perform(get("/api/weather/forecast")
                        .param("latitude", "30.27")
                        .param("longitude", "120.15")
                        .header(HttpHeaders.IF_NONE_MATCH, forecastEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.fetchedAt").value("2026-12-31T09:00:00Z"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedForecastEtag).isNotBlank().isNotEqualTo(forecastEtag);

        String otherCoordForecastEtag = mvc.perform(get("/api/weather/forecast")
                        .param("latitude", "31.23")
                        .param("longitude", "121.47")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedForecastEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherCoordForecastEtag).isNotBlank().isNotEqualTo(updatedForecastEtag);

        // Switch account with identical payloads -> must not hit 304
        when(current.accountId(any())).thenReturn("acc-2");
        when(current.id(any())).thenReturn("wd");

        assertThat(mvc.perform(get("/api/weather/locations")
                        .param("query", "杭州")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedLocEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedLocEtag);
        assertThat(mvc.perform(get("/api/weather/forecast")
                        .param("latitude", "30.27")
                        .param("longitude", "120.15")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedForecastEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedForecastEtag);
    }

    @Test
    void anonymousVisitorCannotReadWeatherEndpoints() {
        MockHttpServletRequest http = new MockHttpServletRequest();
        when(current.id(http)).thenReturn(null);
        WeatherController controller = new WeatherController(service, current);

        assertThatThrownBy(() -> controller.locations("杭州", http))
                .isInstanceOf(UnauthorizedException.class);
        assertThatThrownBy(() -> controller.forecast(30.27, 120.15, http))
                .isInstanceOf(UnauthorizedException.class);
    }
}
