from sopfiles.bag_carrying_sops import BAG_CARRYING_SOPS
from sopfiles.caddies_sops import CADDIES_SOPS
from sopfiles.code_of_conduct_new_format import CODE_OF_CONDUCT_NEW
from sopfiles.culture_philosophy_new_format import CULTURE_PHILOSOPHY_NEW
from sopfiles.Customs import CUSTOMS_SOPS
from sopfiles.Dress_Code import DRESS_CODE_SOPS
from sopfiles.Golf_Carts import GOLF_CART_SOPS
from sopfiles.Guest_Play import GUEST_PLAY_SOPS
from sopfiles.Junior_Play import JUNIOR_PLAY_SOPS
from sopfiles.Membership_Summary import MEMBERSHIP_SOPS
from sopfiles.membership_classifications_new_format import MEMBERSHIP_CLASSIFICATIONS_NEW
from sopfiles.policies_for_members_and_guests import POLICIES_FOR_MEMBERS_AND_GUESTS
from sopfiles.staff_expectations_new_format import STAFF_EXPECTATIONS_NEW

SAMPLE_SOPS = (
    BAG_CARRYING_SOPS +
    CADDIES_SOPS +
    CODE_OF_CONDUCT_NEW +
    CULTURE_PHILOSOPHY_NEW +
    CUSTOMS_SOPS +
    DRESS_CODE_SOPS +
    GOLF_CART_SOPS +
    GUEST_PLAY_SOPS +
    JUNIOR_PLAY_SOPS +
    MEMBERSHIP_CLASSIFICATIONS_NEW +
    MEMBERSHIP_SOPS +
    POLICIES_FOR_MEMBERS_AND_GUESTS +
    STAFF_EXPECTATIONS_NEW
)
# This logic needs to be reworked so that we can fit the old JSON SOP structure with the new dict based one.