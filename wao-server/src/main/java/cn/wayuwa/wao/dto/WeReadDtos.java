package cn.wayuwa.wao.dto;

import java.util.List;

/** 微信读书官方 Skill 集成契约（weread-v1）。 */
public final class WeReadDtos {
    private WeReadDtos() {}

    public record WeReadBindingDto(
            boolean bound,
            String keyHint,
            boolean shareReadingEnabled,
            String lastSyncedAt) {}

    public record SaveWeReadBindingRequest(
            String apiKey,
            Boolean shareReadingEnabled) {}

    public record DailyBarDto(
            String date,
            String label,
            long durationSec) {}

    public record WeReadBookDto(
            String bookId,
            String title,
            String author,
            String cover,
            String category,
            int progress,
            long readingTimeSec,
            long readUpdateTime,
            boolean finishReading,
            boolean isTop,
            int secret,
            int noteCount,
            int reviewCount,
            int bookmarkCount,
            int totalNoteCount,
            String readerLink,
            String deepLink) {}

    public record WeReadAlbumDto(
            String albumId,
            String title,
            String author,
            String cover,
            int secret,
            String readerLink,
            String deepLink,
            long readUpdateTime) {}

    public record WeReadOverviewDto(
            boolean stale,
            String error,
            long weeklyDurationSec,
            long weeklyCompareSec,
            int weeklyActiveDays,
            int streakDays,
            List<DailyBarDto> dailyBars,
            int shelfTotalCount,
            int ebookCount,
            int albumCount,
            int mpCount,
            List<WeReadBookDto> topBooks,
            List<WeReadBookDto> books,
            List<WeReadAlbumDto> albums,
            String syncedAt,
            int cooldownRemainingSec) {
        public WeReadOverviewDto {
            dailyBars = dailyBars == null ? List.of() : dailyBars;
            topBooks = topBooks == null ? List.of() : topBooks;
            books = books == null ? List.of() : books;
            albums = albums == null ? List.of() : albums;
        }
    }

    public record WeReadBookMetaDto(
            String bookId,
            String title,
            String author,
            String cover,
            int progress,
            long readingTimeSec,
            int secret,
            String readerLink) {}

    public record WeReadNoteItemDto(
            String id,
            String type,
            String markText,
            String thoughtText,
            String createdAt) {}

    public record WeReadChapterNotesDto(
            int chapterUid,
            String chapterTitle,
            List<WeReadNoteItemDto> items) {}

    public record WeReadBookNotesDto(
            WeReadBookMetaDto book,
            List<WeReadChapterNotesDto> chapters,
            boolean stale,
            String error) {}

    public record WeReadImportFileRequest(
            String sourceType,
            String sourceId) {}

    public record WeReadImportFileResponse(
            boolean ok,
            String title) {}

    public record PeerReadingBookDto(
            String title,
            String author,
            int progress,
            String updatedAt,
            String bookId,
            String cover,
            String readerLink) {}

    public record WeReadPeerReadingDto(
            boolean visible,
            PeerReadingBookDto book) {}

    public record ShareWeReadQuoteRequest(
            String roomId,
            String bookId,
            String bookTitle,
            String chapterTitle,
            String quote,
            String thought) {}

    public record ShareWeReadQuoteResponse(
            boolean ok,
            String roomId,
            long seq) {}
}
