package cn.wayuwa.wao.service;

import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import cn.wayuwa.wao.common.BadRequestException;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import java.util.List;
import org.junit.jupiter.api.Test;

class MaterialRecentServiceTest {
    @Test void mergesConcurrentVisitsAndNeverStoresUrlsOrNames() {
        var mapper = mock(MemberPreferenceMapper.class);
        var service = new MaterialRecentService(mapper);
        String key = MaterialRecentService.KEY;
        when(mapper.find("one", key)).thenReturn("private:b", "image:a\npage:1\nprivate:b");
        String expected = "image:a\npage:1\nprivate:b";
        when(mapper.compareAndSet("one", key, expected,"page:1\nimage:a\nprivate:b")).thenReturn(1);
        assertEquals(List.of("page:1","image:a","private:b"), service.visit("one","page:1"));
        assertEquals(List.of(), service.list("two"));
        assertThrows(BadRequestException.class, () -> service.visit("one","link:https://example.org"));
        assertThrows(BadRequestException.class, () -> service.visit("one","file:a\nfile:b"));
        when(mapper.compareAndSet("one", key, expected, "")).thenReturn(1);
        service.clear("one");
        verify(mapper).compareAndSet("one",key,expected,"");
    }
}
