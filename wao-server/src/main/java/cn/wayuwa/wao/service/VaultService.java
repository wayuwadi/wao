package cn.wayuwa.wao.service;

import java.nio.charset.StandardCharsets;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.domain.VaultGroupEntity;
import cn.wayuwa.wao.domain.VaultItemEntity;
import cn.wayuwa.wao.dto.CreateVaultGroupRequest;
import cn.wayuwa.wao.dto.CreateVaultItemRequest;
import cn.wayuwa.wao.dto.PatchVaultGroupRequest;
import cn.wayuwa.wao.dto.PatchVaultItemRequest;
import cn.wayuwa.wao.dto.VaultGroupDto;
import cn.wayuwa.wao.dto.VaultItemDto;
import cn.wayuwa.wao.mapper.VaultGroupMapper;
import cn.wayuwa.wao.mapper.VaultItemMapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 密钥库域服务：分组 / 条目的增删改查，密码字段以 AES-256-GCM 加密后落库。
 *
 * <p>密码库归属到人：每个分组都记 {@code owner_member_id}，所有读写都只在当前成员自己的分组里
 * 生效，别人的分组既看不到也点不到（见 ADR-024）。条目的归属跟随所在分组，不再单独记一列。
 *
 * <p>列表 / 详情接口从不返回密码明文，只在 {@link #revealSecret} 中按需解密一次；这是服务端静态加密，
 * 具体信任边界见 {@link VaultCryptoService} 的类注释。
 */
@Service
public class VaultService {

    private static final Logger log = LoggerFactory.getLogger(VaultService.class);

    /** 每个成员默认分组的初始名字；建出来之后可以随便改名，身份由 is_default 标记维持。 */
    public static final String DEFAULT_GROUP_NAME = "未分组";
    /** 密钥库条目网址最大长度，与 vault_item.site (VARCHAR(2048)) 对齐。 */
    public static final int MAX_SITE_LENGTH = 2048;
    private static final int MAX_CLI_SECRET_BYTES = 8192;
    public enum DeviceService {
        DEVOPS("devops", "星狮 DevOps · 设备授权", "https://devops.xingshiapp.cn"),
        MYSQL("mysql", "MySQL MCP · 设备授权", null),
        APPLET("applet", "小程序 Auth · 设备授权", null);

        private final String path;
        private final String name;
        private final String site;
        private final Pattern envelope;

        DeviceService(String path, String name, String site) {
            this.path = path;
            this.name = name;
            this.site = site;
            envelope = Pattern.compile("wao-" + path + "-v1\\.[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{16,8000}");
        }

        public String permission() { return "vault_" + path; }
    }

    public record CliItem(String id, String name, boolean hasSecret) {}
    public record CliSave(CliItem item, boolean saved) {}
    public record DeviceEnvelope(String envelope, String revision) {
        @Override public String toString() { return "VaultDeviceEnvelope"; }
    }

    private final VaultGroupMapper groupMapper;
    private final VaultItemMapper itemMapper;
    private final VaultCryptoService crypto;

    public VaultService(VaultGroupMapper groupMapper, VaultItemMapper itemMapper, VaultCryptoService crypto) {
        this.groupMapper = groupMapper;
        this.itemMapper = itemMapper;
        this.crypto = crypto;
    }

    /**
     * 列出当前成员自己的分组及其条目（不含密码明文）。
     *
     * @param ownerId 当前登录成员 id
     * @return 该成员的分组列表；第一次访问时会自动带上一个空的「未分组」
     */
    public List<VaultGroupDto> listGroups(String ownerId) {
        ensureDefaultGroup(ownerId);
        List<VaultGroupEntity> groups = groupMapper.selectList(ownedGroups(ownerId)
                .orderByAsc(VaultGroupEntity::getOrd));
        if (groups.isEmpty()) return List.of();
        List<String> groupIds = groups.stream().map(VaultGroupEntity::getId).toList();
        Map<String, List<VaultItemEntity>> itemsByGroup = itemMapper.selectList(
                        new LambdaQueryWrapper<VaultItemEntity>()
                                .in(VaultItemEntity::getGroupId, groupIds)
                                .orderByAsc(VaultItemEntity::getOrd))
                .stream().collect(Collectors.groupingBy(VaultItemEntity::getGroupId));
        return groups.stream()
                .map(g -> new VaultGroupDto(g.getId(), g.getName(),
                        itemsByGroup.getOrDefault(g.getId(), List.of()).stream().map(this::toDto).toList(),
                        isDefault(g)))
                .toList();
    }

    /**
     * 新建分组，归属到当前成员。
     *
     * @param req     分组名
     * @param ownerId 当前登录成员 id
     * @return 新建的分组
     */
    public VaultGroupDto createGroup(CreateVaultGroupRequest req, String ownerId) {
        VaultGroupEntity e = new VaultGroupEntity();
        e.setId("vg" + System.currentTimeMillis());
        e.setName(req.name().trim());
        e.setOwnerMemberId(ownerId);
        e.setIsDefault(false);
        e.setOrd(nextOrd(groupMapper.selectCount(ownedGroups(ownerId))));
        groupMapper.insert(e);
        return new VaultGroupDto(e.getId(), e.getName(), List.of(), false);
    }

    /**
     * 持久化分组拖拽后的顺序；不属于当前成员的 id 被忽略，避免用他人分组探测存在性。
     *
     * @param ids     期望顺序的分组 id
     * @param ownerId 当前登录成员 id
     */
    @Transactional
    public void reorderGroups(List<String> ids, String ownerId) {
        if (ids == null) return;
        int ord = 1;
        for (String id : ids) {
            VaultGroupEntity group = groupMapper.selectById(id);
            if (group != null && owns(group, ownerId)) {
                group.setOrd(ord++);
                groupMapper.updateById(group);
            }
        }
    }

    /**
     * 重命名分组。
     *
     * @param id      分组 id
     * @param req     新分组名
     * @param ownerId 当前登录成员 id
     * @return 重命名后的分组（含条目）
     */
    public VaultGroupDto renameGroup(String id, PatchVaultGroupRequest req, String ownerId) {
        VaultGroupEntity e = requireGroup(id, ownerId);
        if (req.name() != null && !req.name().isBlank()) {
            e.setName(req.name().trim());
            groupMapper.updateById(e);
        }
        List<VaultItemDto> items = itemMapper.selectList(new LambdaQueryWrapper<VaultItemEntity>()
                        .eq(VaultItemEntity::getGroupId, id).orderByAsc(VaultItemEntity::getOrd))
                .stream().map(this::toDto).toList();
        return new VaultGroupDto(e.getId(), e.getName(), items, isDefault(e));
    }

    /**
     * 删除分组，级联删除其下条目。
     *
     * @param id      分组 id
     * @param ownerId 当前登录成员 id
     */
    @Transactional
    public void deleteGroup(String id, String ownerId) {
        VaultGroupEntity group = groupMapper.selectOne(ownedGroups(ownerId).eq(VaultGroupEntity::getId, id).last("FOR UPDATE"));
        if (group == null) throw new NotFoundException("密钥库分组不存在：" + id);
        if (isDefault(group)) {
            throw new IllegalArgumentException("默认分组不能删除");
        }
        itemMapper.delete(new LambdaQueryWrapper<VaultItemEntity>().eq(VaultItemEntity::getGroupId, id));
        groupMapper.deleteById(id);
    }

    /**
     * 新建条目；secret 非空时立即加密存储，永不以明文落库。
     *
     * @param req     条目内容
     * @param ownerId 当前登录成员 id
     * @return 新建的条目（不含密码明文）
     */
    public VaultItemDto createItem(CreateVaultItemRequest req, String ownerId) {
        String groupId = req.groupId() == null || req.groupId().isBlank()
                ? ensureDefaultGroup(ownerId).getId() : req.groupId();
        requireGroup(groupId, ownerId);
        String normalizedSite = normalizeSite(req.site());
        VaultItemEntity e = new VaultItemEntity();
        e.setId("vi" + UUID.randomUUID().toString().replace("-", "").substring(0, 30));
        e.setGroupId(groupId);
        e.setName(req.name().trim());
        e.setIcon(blankOr(req.icon(), "ri-key-2-line"));
        e.setUserName(req.user());
        e.setSite(normalizedSite);
        e.setNote(req.note());
        applySecret(e, req.secret());
        e.setUpdatedLabel("刚刚");
        e.setOrd(nextOrd(itemMapper.selectCount(
                new LambdaQueryWrapper<VaultItemEntity>().eq(VaultItemEntity::getGroupId, groupId))));
        itemMapper.insert(e);
        return toDto(e);
    }

    public List<CliItem> findForCli(String ownerId, String name, String account, String group) {
        String groupId = group == null ? null : cliGroupId(ownerId, group, false);
        return matchingItems(ownerId, cliLabel(name), account == null ? null : cliLabel(account), groupId)
                .stream().map(VaultService::toCliItem).toList();
    }

    /** Looks up the member's single managed entry for this device and returns only an encrypted envelope. */
    public DeviceEnvelope deviceEnvelope(DeviceService service, String ownerId, String device) {
        VaultItemEntity item = deviceItem(ownerId, deviceId(service, ownerId, device));
        if (item == null) return null;
        String envelope = crypto.decrypt(item.getSecretCiphertext(), item.getSecretNonce());
        if (!service.envelope.matcher(envelope).matches()) throw new ConflictException("设备授权条目已被修改，请检查密码本");
        return new DeviceEnvelope(envelope, revision(item));
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public String saveDeviceEnvelope(DeviceService service, String ownerId, String device, String envelope, String expectedRevision,
            String group, String name) {
        String id = deviceId(service, ownerId, device);
        if (envelope == null || envelope.length() > MAX_CLI_SECRET_BYTES || !service.envelope.matcher(envelope).matches()) {
            throw new BadRequestException("设备授权必须为受支持的加密格式");
        }
        String groupId = lockDefaultCliGroup(ownerId);
        VaultItemEntity item = deviceItem(ownerId, id);
        if (item == null) {
            if (expectedRevision != null) throw new ConflictException("授权条目已移除，请刷新后重试");
            if (group != null) groupId = cliGroupId(ownerId, group, true);
            item = new VaultItemEntity();
            item.setId(id);
            item.setGroupId(groupId);
            item.setName(name == null ? service.name : cliLabel(name));
            item.setIcon("ri-key-2-line");
            item.setSite(service.site);
            item.setNote("设备密钥由本机钥匙串管理。删除此条目会解除该设备的密码本备份。");
            item.setUpdatedLabel("刚刚");
            item.setOrd(nextOrd(itemMapper.selectCount(new LambdaQueryWrapper<VaultItemEntity>().eq(VaultItemEntity::getGroupId, groupId))));
            applySecret(item, envelope);
            itemMapper.insert(item);
            return revision(item);
        }
        if (!revision(item).equals(expectedRevision)) throw new ConflictException("授权条目已变更，请刷新后重试");
        byte[] previous = item.getSecretCiphertext();
        applySecret(item, envelope);
        if (itemMapper.update(null, new LambdaUpdateWrapper<VaultItemEntity>()
                .eq(VaultItemEntity::getId, id).eq(VaultItemEntity::getGroupId, item.getGroupId())
                .eq(VaultItemEntity::getSecretCiphertext, previous)
                .set(VaultItemEntity::getSecretCiphertext, item.getSecretCiphertext())
                .set(VaultItemEntity::getSecretNonce, item.getSecretNonce())
                .set(VaultItemEntity::getUpdatedLabel, "刚刚")) != 1) {
            throw new ConflictException("授权条目已变更，请刷新后重试");
        }
        return revision(item);
    }

    private VaultItemEntity deviceItem(String ownerId, String id) {
        VaultItemEntity item = itemMapper.selectById(id);
        if (item == null) return null;
        requireGroup(item.getGroupId(), ownerId);
        if (item.getSecretCiphertext() == null || item.getSecretNonce() == null) throw new ConflictException("设备授权条目缺少密文");
        return item;
    }

    private static String deviceId(DeviceService service, String ownerId, String device) {
        if (device == null || !device.matches("[a-f0-9]{32}")) throw new BadRequestException("设备标识无效");
        return "vc" + UUID.nameUUIDFromBytes(("wao:vault-" + service.path + ":" + ownerId + ":" + device).getBytes(StandardCharsets.UTF_8))
                .toString().replace("-", "").substring(0, 30);
    }

    private static String revision(VaultItemEntity item) {
        return HexFormat.of().formatHex(item.getSecretNonce());
    }

    /** Serializes CLI creation per owner and fills an existing empty item only if it is still empty. */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public CliSave saveForCli(String ownerId, String name, String account, String secret, String group) {
        name = cliLabel(name);
        account = account == null ? null : cliLabel(account);
        if (secret == null || secret.isBlank() || secret.getBytes(StandardCharsets.UTF_8).length > MAX_CLI_SECRET_BYTES) {
            throw new BadRequestException("请输入有效凭据，最多 8192 个 UTF-8 字节");
        }
        String defaultId = lockDefaultCliGroup(ownerId);
        String groupId = group == null ? null : cliGroupId(ownerId, group, true);
        List<VaultItemEntity> items = matchingItems(ownerId, name, account, groupId);
        if (items.size() > 1) throw new ConflictException("有多个同名条目，请用账号区分或在密码本整理条目");
        if (items.isEmpty()) {
            VaultItemDto created = createItem(new CreateVaultItemRequest(groupId == null ? defaultId : groupId,
                    name, null, account, null, null, secret), ownerId);
            return new CliSave(new CliItem(created.id(), created.name(), true), true);
        }

        VaultItemEntity existing = items.get(0);
        if (toCliItem(existing).hasSecret()) return new CliSave(toCliItem(existing), false);
        VaultCryptoService.Encrypted encrypted = crypto.encrypt(secret);
        int updated = itemMapper.update(null, new LambdaUpdateWrapper<VaultItemEntity>()
                .eq(VaultItemEntity::getId, existing.getId()).eq(VaultItemEntity::getGroupId, existing.getGroupId())
                .isNull(VaultItemEntity::getSecretCiphertext)
                .set(VaultItemEntity::getSecretCiphertext, encrypted.ciphertext())
                .set(VaultItemEntity::getSecretNonce, encrypted.nonce())
                .set(VaultItemEntity::getUpdatedLabel, "刚刚"));
        if (updated != 1) throw new ConflictException("密码本条目已变更，请重新查找");
        return new CliSave(new CliItem(existing.getId(), existing.getName(), true), true);
    }

    private String lockDefaultCliGroup(String ownerId) {
        String id = ensureDefaultGroup(ownerId).getId();
        groupMapper.selectOne(ownedGroups(ownerId).eq(VaultGroupEntity::getId, id).last("FOR UPDATE"));
        return id;
    }

    public void checkCliGroup(String ownerId, String name) {
        cliGroupId(ownerId, name, false);
    }

    private String cliGroupId(String ownerId, String name, boolean lock) {
        String exactName = cliLabel(name);
        if (exactName.length() > 64) throw new BadRequestException("分组名最多 64 字符");
        var query = ownedGroups(ownerId).eq(VaultGroupEntity::getName, exactName);
        if (lock) query.last("FOR UPDATE");
        List<VaultGroupEntity> matches = groupMapper.selectList(query).stream()
                .filter(group -> exactName.equals(group.getName())).toList();
        if (matches.size() != 1) throw new ConflictException("本人密码本中须有唯一同名分组");
        return matches.get(0).getId();
    }

    private List<VaultItemEntity> matchingItems(String ownerId, String name, String account, String groupId) {
        List<String> groupIds = groupId == null
                ? groupMapper.selectList(ownedGroups(ownerId)).stream().map(VaultGroupEntity::getId).toList()
                : List.of(groupId);
        if (groupIds.isEmpty()) return List.of();
        return itemMapper.selectList(new LambdaQueryWrapper<VaultItemEntity>().in(VaultItemEntity::getGroupId, groupIds)
                        .eq(VaultItemEntity::getName, name).eq(account != null, VaultItemEntity::getUserName, account))
                .stream().filter(item -> name.equals(item.getName()) && (account == null || account.equals(item.getUserName())))
                .toList();
    }

    private static CliItem toCliItem(VaultItemEntity item) {
        return new CliItem(item.getId(), item.getName(), item.getSecretCiphertext() != null);
    }

    private static String cliLabel(String value) {
        if (value == null || value.isBlank() || value.strip().length() > 128 || value.chars().anyMatch(Character::isISOControl)) {
            throw new BadRequestException("条目名、账号或分组名须为 1 至 128 字符，且不能含控制字符");
        }
        return value.strip();
    }

    /**
     * 局部更新条目。
     *
     * @param id      条目 id
     * @param req     要更新的字段
     * @param ownerId 当前登录成员 id
     * @return 更新后的条目（不含密码明文）
     */
    public VaultItemDto updateItem(String id, PatchVaultItemRequest req, String ownerId) {
        VaultItemEntity e = requireItem(id, ownerId);
        if (id.startsWith("vc") && req.secret() != null && !req.secret().isBlank()) {
            throw new BadRequestException("设备授权请通过 WAO CLI 更新");
        }
        if (req.name() != null && !req.name().isBlank()) {
            e.setName(req.name().trim());
        }
        if (req.icon() != null && !req.icon().isBlank()) {
            e.setIcon(req.icon());
        }
        if (req.user() != null) {
            e.setUserName(req.user());
        }
        if (req.site() != null) {
            e.setSite(normalizeSite(req.site()));
        }
        if (req.note() != null) {
            e.setNote(req.note());
        }
        if (req.groupId() != null && !req.groupId().isBlank()) {
            requireGroup(req.groupId(), ownerId);
            e.setGroupId(req.groupId());
        }
        if (req.secret() != null && !req.secret().isBlank()) {
            applySecret(e, req.secret());
        }
        e.setUpdatedLabel("刚刚");
        itemMapper.updateById(e);
        return toDto(e);
    }

    /**
     * 删除条目。
     *
     * @param id      条目 id
     * @param ownerId 当前登录成员 id
     */
    public void deleteItem(String id, String ownerId) {
        requireItem(id, ownerId);
        itemMapper.deleteById(id);
    }

    /**
     * 解密并返回一次密码明文；条目未设置密码时返回 null（演示种子数据即此情况）。
     *
     * @param id      条目 id
     * @param ownerId 当前登录成员 id
     * @return 密码明文，未设置时为 null
     */
    public String revealSecret(String id, String ownerId) {
        VaultItemEntity e = requireItem(id, ownerId);
        if (e.getSecretCiphertext() == null || e.getSecretNonce() == null) {
            return null;
        }
        return crypto.decrypt(e.getSecretCiphertext(), e.getSecretNonce());
    }

    private void applySecret(VaultItemEntity e, String secret) {
        if (secret == null || secret.isBlank()) {
            e.setSecretCiphertext(null);
            e.setSecretNonce(null);
            return;
        }
        VaultCryptoService.Encrypted enc = crypto.encrypt(secret);
        e.setSecretCiphertext(enc.ciphertext());
        e.setSecretNonce(enc.nonce());
    }

    private VaultItemDto toDto(VaultItemEntity e) {
        return new VaultItemDto(e.getId(), e.getName(), e.getIcon(), e.getUserName(), e.getSite(), e.getNote(),
                e.getUpdatedLabel(), e.getSecretCiphertext() != null);
    }

    /**
     * 取一个属于当前成员的分组。
     *
     * <p>别人的分组一律按「不存在」处理，而不是「无权访问」：后者等于确认了这个 id 真实存在。
     */
    private VaultGroupEntity requireGroup(String id, String ownerId) {
        VaultGroupEntity e = groupMapper.selectById(id);
        if (e == null || !owns(e, ownerId)) {
            throw new NotFoundException("密钥库分组不存在：" + id);
        }
        return e;
    }

    private VaultItemEntity requireItem(String id, String ownerId) {
        VaultItemEntity e = itemMapper.selectById(id);
        if (e == null) {
            throw new NotFoundException("密钥库条目不存在：" + id);
        }
        VaultGroupEntity group = groupMapper.selectById(e.getGroupId());
        if (group == null || !owns(group, ownerId)) {
            throw new NotFoundException("密钥库条目不存在：" + id);
        }
        return e;
    }

    private static boolean owns(VaultGroupEntity group, String ownerId) {
        return ownerId != null && ownerId.equals(group.getOwnerMemberId());
    }

    private LambdaQueryWrapper<VaultGroupEntity> ownedGroups(String ownerId) {
        return new LambdaQueryWrapper<VaultGroupEntity>().eq(VaultGroupEntity::getOwnerMemberId, ownerId);
    }

    private static boolean isDefault(VaultGroupEntity group) {
        return Boolean.TRUE.equals(group.getIsDefault());
    }

    /**
     * 当前成员的默认分组，没有就地建一个——每个人都得有个不用起名就能丢东西的地方。
     *
     * <p>按 {@code is_default} 标记找，不按名字找：名字是用户的，改完名它还是同一个默认分组。
     * 旧实现按名字找、按固定 id 插，成员一改名就每次都拿同一个主键重复插入，读列表直接 409（见 ADR-036）。
     */
    private VaultGroupEntity ensureDefaultGroup(String ownerId) {
        VaultGroupEntity existing = findDefaultGroup(ownerId);
        if (existing != null) return existing;
        VaultGroupEntity group = new VaultGroupEntity();
        group.setId(freeDefaultGroupId(ownerId));
        group.setName(DEFAULT_GROUP_NAME);
        group.setOwnerMemberId(ownerId);
        group.setIsDefault(true);
        group.setOrd(0);
        groupMapper.ensureDefault(group);
        VaultGroupEntity saved = groupMapper.selectById(group.getId());
        if (saved == null || !isDefault(saved) || !owns(saved, ownerId)) {
            throw new ConflictException("默认分组已变更，请重新打开密码本");
        }
        return saved;
    }

    private VaultGroupEntity findDefaultGroup(String ownerId) {
        return groupMapper.selectList(ownedGroups(ownerId)
                        .eq(VaultGroupEntity::getIsDefault, true).orderByAsc(VaultGroupEntity::getOrd, VaultGroupEntity::getId))
                .stream().findFirst().orElse(null);
    }

    /** Repeated initializations for the same member compete on one deterministic primary key. */
    private String freeDefaultGroupId(String ownerId) {
        String readable = "vg-default-" + ownerId;
        if (readable.length() <= 32) {
            VaultGroupEntity occupied = groupMapper.selectById(readable);
            if (occupied == null || (isDefault(occupied) && owns(occupied, ownerId))) return readable;
        }
        UUID fallback = UUID.nameUUIDFromBytes(("wao:vault-default:" + ownerId).getBytes(StandardCharsets.UTF_8));
        return "vg" + fallback.toString().replace("-", "").substring(0, 30);
    }

    private static String normalizeSite(String site) {
        if (site == null) return null;
        String normalized = site.trim();
        if (normalized.length() > MAX_SITE_LENGTH) {
            log.warn("Rejected vault item site exceeding max length: length={}, max={}",
                    normalized.length(), MAX_SITE_LENGTH);
            throw new BadRequestException("网址长度不能超过 " + MAX_SITE_LENGTH + " 个字符");
        }
        return normalized;
    }

    private static String blankOr(String value, String fallback) {
        return value == null || value.isBlank() ? fallback : value.trim();
    }

    private static int nextOrd(Long existingCount) {
        return (existingCount == null ? 0 : existingCount.intValue()) + 1;
    }
}
