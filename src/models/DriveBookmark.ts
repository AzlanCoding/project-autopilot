import {
  Model,
  InferAttributes,
  InferCreationAttributes,
  CreationOptional,
  DataTypes,
  Sequelize,
  ModelStatic
} from 'sequelize';

/**
 * A Drive file, folder or shared drive Sofia saved so she can find it again without searching — her own
 * landmarks (the club's shared drive, a project folder). Replaces the ids she used to keep as core memories.
 */
export class DriveBookmark extends Model<InferAttributes<DriveBookmark>, InferCreationAttributes<DriveBookmark>> {
  /** The Drive file/folder id (a shared drive's root folder id is its drive id). */
  declare id: string;
  declare name: string;
  declare kind: 'file' | 'folder' | 'drive';
  declare link: string;
  /** The shared drive it lives in, if any. */
  declare driveId: CreationOptional<string | null>;
  declare created_at: CreationOptional<Date>;

  static register(sequelize: Sequelize): ModelStatic<DriveBookmark> {
    DriveBookmark.init(
      {
        id: { type: DataTypes.STRING(64), primaryKey: true },
        name: { type: DataTypes.TEXT, allowNull: false },
        kind: { type: DataTypes.STRING(16), allowNull: false },
        link: { type: DataTypes.TEXT, allowNull: false },
        driveId: { type: DataTypes.STRING(64), allowNull: true },
        created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      },
      { sequelize, tableName: 'DriveBookmarkStore', timestamps: false }
    );
    return DriveBookmark;
  }
}
