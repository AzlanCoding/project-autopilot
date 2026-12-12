import { ModelStatic } from 'sequelize';
import { Logger } from 'pino';
import type Store from './store';
import { DriveBookmark } from '../models/DriveBookmark';

/** Drive files, folders and shared drives Sofia saved so she can find them again. */
export class BookmarkService {
  constructor(private store: Store, private logger: Logger) { }

  private get Bookmarks() {
    return this.store.db.models.DriveBookmarkStore as ModelStatic<DriveBookmark>;
  }

  /** Saves a bookmark, refreshing it if the id is already saved. */
  async save(bookmark: { id: string, name: string, kind: 'file' | 'folder' | 'drive', link: string, driveId?: string | null }) {
    const [saved] = await this.Bookmarks.upsert({ ...bookmark, driveId: bookmark.driveId ?? null });
    return saved;
  }

  list(): Promise<DriveBookmark[]> {
    return this.Bookmarks.findAll({ order: [['name', 'ASC']] });
  }

  /** Removes a bookmark by its Drive id or its name. Returns whether one was removed. */
  async remove(idOrName: string): Promise<boolean> {
    const target = (await this.Bookmarks.findByPk(idOrName)) ?? (await this.Bookmarks.findOne({ where: { name: idOrName } }));
    if (!target) {
      return false;
    }
    await target.destroy();
    return true;
  }
}
