package cn.wayuwa.wao.service;

import java.util.List;

import cn.wayuwa.wao.domain.AreaEntity;
import cn.wayuwa.wao.dto.AreaDto;
import cn.wayuwa.wao.mapper.AreaMapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import org.springframework.stereotype.Service;

/** 人生领域读取服务。 */
@Service
public class AreaService {

    private final AreaMapper areaMapper;

    public AreaService(AreaMapper areaMapper) {
        this.areaMapper = areaMapper;
    }

    /**
     * 列出全部人生领域。
     *
     * @return 领域列表
     */
    public List<AreaDto> list() {
        return areaMapper.selectList(new LambdaQueryWrapper<AreaEntity>()
                        .select(AreaEntity::getId, AreaEntity::getName, AreaEntity::getColor)).stream()
                .map(e -> new AreaDto(e.getId(), e.getName(), e.getColor()))
                .toList();
    }

    /** 计算人生领域列表轻量强 ETag（纳入全部领域 id/name/color）。 */
    public String listEtag(List<AreaDto> areas) {
        var md = ListPageSupport.sha256();
        ListPageSupport.feed(md, "areas-v1");
        ListPageSupport.feed(md, areas == null ? 0 : areas.size());
        if (areas != null) {
            for (AreaDto a : areas) {
                ListPageSupport.feed(md, a.id());
                ListPageSupport.feed(md, a.name());
                ListPageSupport.feed(md, a.color());
            }
        }
        return ListPageSupport.finishEtag(md);
    }
}
