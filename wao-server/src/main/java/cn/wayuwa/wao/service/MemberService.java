package cn.wayuwa.wao.service;

import java.util.List;

import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.domain.OrgEntity;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.dto.OrgDto;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.mapper.OrgMapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import org.springframework.stereotype.Service;

/** 组织与成员读取服务。 */
@Service
public class MemberService {

    private final MemberMapper memberMapper;
    private final OrgMapper orgMapper;

    public MemberService(MemberMapper memberMapper, OrgMapper orgMapper) {
        this.memberMapper = memberMapper;
        this.orgMapper = orgMapper;
    }

    /**
     * 列出组织内全部成员。
     *
     * @return 成员列表
     */
    public List<MemberDto> list() {
        return memberMapper.directory().stream()
                .map(this::toDto)
                .toList();
    }

    /**
     * 返回当前（唯一）组织信息。
     *
     * @return 组织
     * @throws NotFoundException 组织未初始化时
     */
    public OrgDto org() {
        OrgEntity e = orgMapper.selectOne(new LambdaQueryWrapper<OrgEntity>()
                .select(OrgEntity::getId, OrgEntity::getName)
                .last("LIMIT 1"));
        if (e == null) {
            throw new NotFoundException("组织不存在");
        }
        return new OrgDto(e.getId(), e.getName(), memberMapper.directory().size());
    }

    /** 计算成员目录轻量强 ETag（纳入目录成员全部展示字段，确保零陈旧 304）。 */
    public String listEtag(List<MemberDto> members) {
        var md = ListPageSupport.sha256();
        ListPageSupport.feed(md, "members-v1");
        ListPageSupport.feed(md, members == null ? 0 : members.size());
        if (members != null) {
            for (MemberDto m : members) {
                ListPageSupport.feed(md, m.id());
                ListPageSupport.feed(md, m.name());
                ListPageSupport.feed(md, m.initial());
                ListPageSupport.feed(md, m.color());
                ListPageSupport.feed(md, m.role());
            }
        }
        return ListPageSupport.finishEtag(md);
    }

    /** 计算组织信息轻量强 ETag（纳入 id、名称及当前可见成员数）。 */
    public String orgEtag(OrgDto org) {
        var md = ListPageSupport.sha256();
        ListPageSupport.feed(md, "org-v1");
        if (org != null) {
            ListPageSupport.feed(md, org.id());
            ListPageSupport.feed(md, org.name());
            ListPageSupport.feed(md, org.memberCount());
        }
        return ListPageSupport.finishEtag(md);
    }

    private MemberDto toDto(MemberEntity e) {
        return new MemberDto(e.getId(), e.getName(), e.getInitial(), e.getColor(), e.getRole());
    }
}
