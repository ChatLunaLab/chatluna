<template>
    <el-form class="backend-form" label-position="top">
        <div class="section">
            <div class="section-title">虚拟机设置</div>

            <div class="form-grid">
                <div class="form-cell form-cell-full">
                    <el-form-item>
                        <el-checkbox
                            :model-value="config.keepAlive"
                            @update:model-value="set('keepAlive', $event)"
                        >
                            保留虚拟机（会话关闭时休眠，下次同一会话唤醒继续用）
                        </el-checkbox>
                    </el-form-item>
                </div>

                <div class="form-cell form-cell-full">
                    <el-form-item label="API 密钥">
                        <el-input
                            type="password"
                            show-password
                            :model-value="config.apiKey"
                            placeholder="env:BOXD_API_KEY"
                            @update:model-value="set('apiKey', $event)"
                        />
                    </el-form-item>
                </div>

                <div class="form-cell">
                    <el-form-item label="组织">
                        <el-input
                            :model-value="config.org"
                            placeholder="组织名，留空表示个人账号"
                            @update:model-value="set('org', $event)"
                        />
                    </el-form-item>
                </div>

                <div class="form-cell">
                    <el-form-item label="区域">
                        <el-input
                            :model-value="config.region"
                            placeholder="留空表示默认区域，例如 fra、nyc"
                            @update:model-value="set('region', $event)"
                        />
                    </el-form-item>
                </div>

                <div class="form-cell">
                    <el-form-item label="快照">
                        <el-input
                            :model-value="config.snapshot"
                            placeholder="留空表示使用默认 Ubuntu 镜像"
                            @update:model-value="set('snapshot', $event)"
                        />
                    </el-form-item>
                </div>

                <div class="form-cell">
                    <el-form-item label="机器名前缀">
                        <el-input
                            :model-value="config.namePrefix"
                            placeholder="chatluna"
                            @update:model-value="set('namePrefix', $event)"
                        />
                    </el-form-item>
                </div>
            </div>
        </div>

        <div class="info-box">
            <div class="info-desc">
                每个会话使用一台隔离的 boxd
                虚拟机。点“测试连接”会创建并删除一台虚拟机来检查配置。
            </div>
        </div>
    </el-form>
</template>

<script setup lang="ts">
import type { BoxdBackendConfig } from '../../../../src/types'

const props = defineProps<{
    config: BoxdBackendConfig
}>()

const emit = defineEmits<{
    update: [value: BoxdBackendConfig]
}>()

function set<K extends keyof BoxdBackendConfig>(
    key: K,
    value: BoxdBackendConfig[K]
) {
    emit('update', {
        ...props.config,
        [key]: value
    })
}
</script>
