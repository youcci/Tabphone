// SPDX-License-Identifier: GPL-3.0-or-later
// Force-include in the iOS Foundation probe for check-dyld.mjs only.
#include <mach/mach.h>
#include <mach-o/dyld_images.h>
#include <mach-o/loader.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>

__attribute__((constructor)) static void check_image_info(void) {
    task_dyld_info_data_t info = {0};
    mach_msg_type_number_t count = TASK_DYLD_INFO_COUNT;
    kern_return_t rc = task_info(mach_task_self(), TASK_DYLD_INFO, (task_info_t)&info, &count);
    const struct dyld_all_image_infos *images = (const void *)info.all_image_info_addr;
    if (rc != KERN_SUCCESS || count != TASK_DYLD_INFO_COUNT ||
        info.all_image_info_format != TASK_DYLD_ALL_IMAGE_INFO_64 || !images ||
        info.all_image_info_size < offsetof(struct dyld_all_image_infos, dyldImageLoadAddress)
                                   + sizeof(images->dyldImageLoadAddress)) {
        fprintf(stderr, "dyld probe: missing image table (rc=%d count=%u)\n", rc, count);
        exit(71);
    }
    const struct mach_header *mh = images->dyldImageLoadAddress;
    if (!mh || mh->magic != MH_MAGIC_64 || mh->filetype != MH_DYLINKER ||
        !images->infoArray || !images->infoArrayCount) {
        fprintf(stderr, "dyld probe: invalid loader (version=%u count=%u)\n",
                images->version, images->infoArrayCount);
        exit(72);
    }
    fprintf(stderr, "dyld probe: verified loader (version=%u count=%u)\n",
            images->version, images->infoArrayCount);
}
