import type { ActionsModule } from "@hatch/space-sdk";
import { pilotActions } from "./pilot";
import { scenesActions } from "./scenes";
import { albumActions } from "./album";
import { roleActions } from "./role";
import { wardrobeActions } from "./wardrobe";
import { storyActions } from "./story";
import { voiceActions } from "./voice";
import { backupActions } from "./backup";
import { thumbActions } from "./thumbs";
import { manageActions } from "./manage";
import { autoBackupActions } from "./autobackup";
import { gapActions } from "./gaps";

// 动作入口（瘦身）：按域拆文件，此处只合并各域动作表。
// pilot 示例 / scenes 场景 / album 相册 / role 角色 / wardrobe 衣橱 /
// story 故事 / voice 声音（含生成记录）/ backup 导入核对·证据·自测 /
// core 核心域编排 / manifest 私有清单引擎 / shared 共享工具。
export const Actions = {
  ...pilotActions,
  ...scenesActions,
  ...albumActions,
  ...roleActions,
  ...wardrobeActions,
  ...storyActions,
  ...voiceActions,
  ...backupActions,
  ...thumbActions,
  ...manageActions,
  ...autoBackupActions,
  ...gapActions,
} satisfies ActionsModule;
