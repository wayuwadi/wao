package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.dto.RichDocContentDto;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;

class NoteDrawingPolishTest {
    @Test void retainsBoardAndSnapshotBetweenPolishedParagraphs() throws Exception {
        var tree = new ObjectMapper().readTree("""
            {"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"开头"}]},
            {"type":"drawingCard","attrs":{"id":"dr1","snapshot":"/api/images/p/raw"}},
            {"type":"paragraph","content":[{"type":"text","text":"结尾"}]}]}
            """);
        String link = "[小记草图](/drawings?drawing=dr1)";
        var source = new RichDocContentDto(1, tree, "开头\n\n" + link + "\n\n结尾");
        var polished = NoteDrawingPolish.apply(source, "起因\n\n" + link + "\n\n结论");
        assertThat(polished.document().at("/content/1")).isEqualTo(tree.at("/content/1"));
        assertThat(polished.document().at("/content/2/content/0/text").asText()).isEqualTo("结论");
        assertThat(tree.at("/content/2/content/0/text").asText()).isEqualTo("结尾");
        assertThatThrownBy(() -> NoteDrawingPolish.apply(source, "起因\n\n结论\n\n" + link)).isInstanceOf(ConflictException.class);
    }
}
