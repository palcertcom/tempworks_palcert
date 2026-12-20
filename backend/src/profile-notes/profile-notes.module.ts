import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { StorageModule } from '../common/storage/storage.module';
import { ProfileNotesController } from './profile-notes.controller';
import { ProfileNotesService } from './profile-notes.service';
import { NoteRemindersController } from './note-reminders.controller';
import { NoteRemindersService } from './note-reminders.service';

@Module({
  imports: [PrismaModule, StorageModule],
  controllers: [ProfileNotesController, NoteRemindersController],
  providers: [ProfileNotesService, NoteRemindersService],
  exports: [ProfileNotesService, NoteRemindersService],
})
export class ProfileNotesModule {}
