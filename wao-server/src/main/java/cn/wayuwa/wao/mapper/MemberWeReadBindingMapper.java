package cn.wayuwa.wao.mapper;

import cn.wayuwa.wao.domain.MemberWeReadBindingEntity;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

@Mapper
public interface MemberWeReadBindingMapper extends BaseMapper<MemberWeReadBindingEntity> {

    @Delete("DELETE FROM member_weread_binding WHERE member_id = #{memberId}")
    int hardDeleteByMemberId(@Param("memberId") String memberId);
}
