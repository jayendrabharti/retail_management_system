let user, selected;

exports.setSession = (userId, businessId, verifiedProfile) => {
  user = userId ? { ...verifiedProfile, id: userId } : null;
  selected = businessId;
};

exports.createSupabaseClient = async () => ({
  auth: { getUser: async () => ({ data: { user }, error: null }) },
});
exports.cookies = async () => ({
  get: (name) => name === "current_business_id" && selected ? { value: selected } : undefined,
});
exports.revalidatePath = () => {};
