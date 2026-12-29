# Chef’s Transformations

Add animated transformations and saved forms to your actors in **D&D5e** and **PF2e**. Includes **Fire, Lightning Yellow, Smoke, and Water**.

## Upgrading from 1.2.1

Back up your world and note any custom sound paths before upgrading. Dedicated sounds replace custom audio. Saved custom sound choices no longer play. The module leaves the original audio files in place.

Update the module before importing Patreon Free Pack 2 or the full Sous Chef Pack 1.1.0 ZIP. Existing packs still work. To get the remastered Golden and Golden II animations, import the updated Sous Chef Pack over your existing installation.

## Getting started

1. Enable the module in your world.
2. As GM, right-click an actor in the Actors directory and select **Configure Transformations**. You can also open **Transformations** on the token HUD and click the gear.

   ![Actor context menu showing Configure Transformations](assets/screenshots/actor-right-click.png)

3. Select **Actor default** and open **Animation Gallery**. Preview an animation and click **Use animation**. Choose whether to sustain the aura and mute the transformation or its sustain.
4. Drag an actor from the Actors directory onto the drop zone. Configure its transformation options, name the new form, and click **Save changes**.
5. Use **Transformations** on the token HUD to pick a form or revert. Turn off **GM only** to let owners use saved forms.

Each new form copies the currently displayed animation and sustain settings. Select any form to edit its name, choose a different animation in the gallery, or copy the actor default. Clear the animation with the × button to transform without effects. Under **Actor default**, **Use campaign default** restores the campaign settings. **Set as campaign default on save** applies the actor default across the campaign when you save.

Animations with sound play their intro once. With **Sustain Aura** enabled, the looping visual and its own soundtrack start when the intro ends. On revert the aura plays briefly before the crossfade, stays visible through the change and fades away. With sustain disabled, it returns just for the revert. The revert uses the sustain sound at your **Transformation volume**.

Each player can adjust **Transformation volume** (50% by default) and **Transformation sustain volume** (35% by default) under **Configure Settings → Chef’s Transformations**. Save changes to update active sounds. Set either slider to 0 to silence that phase. **Mute transformation** silences the intro, sustain and revert for everyone while keeping the visuals. It greys out **Mute sustain** and remembers its setting. With **Mute transformation** off, **Mute sustain** fades out the sound after the intro without silencing the revert. Overlapping loops automatically balance. Foundry’s Interface volume affects gameplay audio, and the gallery has its own preview volume.

Sound follows the animation automatically. Fire, Water, Smoke, and Lightning Yellow include sound. The Patreon Free Pack includes sound for Lightning Blue, Lightning Colorful, Black Fire, and Radiant. The Sous Chef Pack includes sound for Golden, Golden II, Necrotic, Druid Fey, and Blood Magic. Patreon Free Pack 2 adds Water II, Ice, Werewolf, Arcane and Eldritch Awakening.

## Installing and removing animation packs

A GM can import the same ZIP again to repair missing videos or update changed ones. Unchanged files are reused. New installs use a folder per world under `Data/chefs-transformations/animation-packs/<pack-id>/world-<world-id>`. Older installations keep their assigned folder. Renamed or retired videos remain tracked for removal with the pack.

To uninstall, open **Manage Transformation Packs** on the host and click the trash icon. Confirm the file list and select **animation-packs** inside the active Foundry User Data folder when prompted. Allow changes only on the correct folder. The module checks the files against the server, deletes the listed videos and verifies removal before clearing the world setting. It keeps the source ZIP, bundled previews, soundtracks and unrelated files. Legacy folders can be shared by copied worlds, so check the exact folder before deleting.

For remote hosting or browsers without folder access, the server administrator can delete the listed videos on the host. Then click the trash icon again and choose **Verify removal**. On a Mac, use Chrome on the host with Foundry opened via localhost, or remove the listed videos in Finder if folder access is blocked. A canceled prompt or failed verification leaves the pack listed. Reimport the ZIP to repair missing files if an operation is interrupted.

## Animation Gallery

As GM, open **Animation Gallery** from **Configure Transformations** or **Manage Transformation Packs**. Click a thumbnail to play a local preview with sound. The gallery always plays the same watermarked previews with the floor and sample token baked in, even after a pack is installed or removed. An animation without a bundled preview is selectable by name only. The playable pack animations are supplied only in their respective ZIPs. Previews show the intro and a sample of the sustain on a sample token. They do not change tokens or broadcast to players.

The gallery includes the four core animations, the Patreon Free Pack, Patreon Free Pack 2 and the Sous Chef Pack. Installed status reflects this world's animation catalog. Select **Download here** for a missing pack or **Update available** for an older pack to get its ZIP and import it in **Manage Transformation Packs**. From actor configuration, **Use animation** selects an available effect. Click **Save changes** in the configuration window to keep the change.

## License

Bundled animations use the [Chef's Transformations Asset License](ASSET-LICENSE.md). You may use them in Foundry games and gameplay recordings, but may not redistribute or resell them as standalone assets or asset packs. This license does not cover the module's code.

## Third-party software

Includes JSZip and pako. Their license notices are in third-party/.
