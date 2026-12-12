package cn.wayuwa.wao.service;

import static org.junit.jupiter.api.Assertions.*;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.transaction.support.TransactionTemplate;

class WordbookServiceTest {
    @Test void privateWordsAndRetries() {
        var ds = new DriverManagerDataSource("jdbc:h2:mem:" + UUID.randomUUID() +
                ";DB_CLOSE_DELAY=-1;MODE=MySQL;LOCK_TIMEOUT=10000", "sa", "");
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V232__personal_lookup.sql")).execute(ds);
        var book = new WordbookService(new JdbcTemplate(ds));
        var tx = new TransactionTemplate(new DataSourceTransactionManager(ds));
        UUID first = UUID.randomUUID();
        var initial = tx.execute(s -> book.record("a", first, "Flag", "提醒"));
        UUID id = UUID.fromString(initial.id());
        assertEquals("提醒", book.savedMeaning("a", "flag"));
        assertNull(book.savedMeaning("b", "flag"));
        assertThrows(ConflictException.class, () -> book.change("b", id, 1, true));
        assertThrows(ConflictException.class, () -> book.change("b", id, 1, null));
        book.change("a", id, 1, true);
        var jobs = IntStream.range(0, 6).mapToObj(i -> CompletableFuture.runAsync(() ->
                tx.execute(s -> book.record("a", i < 3 ? first : UUID.randomUUID(), "flag", "标记")))).toList();
        jobs.forEach(CompletableFuture::join);
        assertTrue(book.list("b", "", true, null, 0).isEmpty());
        var list = book.list("a", "flag", true, true, 0);
        assertEquals(1, list.size());
        assertEquals(4, list.get(0).hits());
        assertThrows(ConflictException.class, () -> book.change("a", id, 1, null));
        book.change("a", id, list.get(0).revision(), null);
        assertThrows(BadRequestException.class, () -> tx.execute(s -> book.record("a", first, "Flag", "提醒")));
        assertTrue(book.list("a", "", false, null, 0).isEmpty());
        assertFalse(java.util.Arrays.equals(WordbookService.key("US"), WordbookService.key("us")));
    }
}
